'use strict';
// 접속 표시(heartbeat)와 손들기 — 설계서 7-4, 8장.
// 학생만 쓴다. 쓰기는 모두 서버가 하고, 교사 화면은 people 과 hands 를 구독해 좌석표를 그린다(public/seats.js).
// 접속자 수는 서버가 세지 않는다(설계 8장 읽기 줄이기: 화면이 people 에서 센다).
const express = require('express');
const U = require('./shared/util');
const { K, incrEx } = require('./shared/redis');

const RATE = {
    heartbeatPerMin: 6,   // 60초 주기 + 이탈과 복귀(5초 묶음) 여유
    handPerMin: 20
};
const sub = (lid, s, id) => `class_lessons/${lid}/${s}/${id}`;

// 수업 확인 문지기 모양은 모든 모듈이 같다: guard(fb, lid, rid, now) — lib/lessons.js 의 assertLessonWritable(감사 F1).
// 주입이 없으면 그것을 그대로 쓴다.
const { assertLessonWritable } = require('./lessons');

function createRouter({ fb, redis, auth, now = Date.now, lessonGuard } = {}) {
    const router = express.Router();
    router.use(express.json({ limit: '16kb' }));
    const guard = lessonGuard || assertLessonWritable;

    const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(e => {
        if (e instanceof U.ClassError) {
            if (e.extra?.retryAfter) res.set('Retry-After', String(e.extra.retryAfter));
            return res.status(e.status).json({ error: e.code, message: e.message, ...(e.extra || {}) });
        }
        next(e);
    });
    async function rate(id, bucket, max, windowSec) {
        const w = Math.floor(now() / (windowSec * 1000));
        let n;
        try { n = await incrEx(redis, K.rl(id, bucket, w), windowSec + 1); }
        catch { U.fail(503, 'redis_down', '잠시 쓸 수 없습니다(저장소 장애).'); }
        if (n > max) {
            const retry = Math.max(1, Math.ceil(((w + 1) * windowSec * 1000 - now()) / 1000));
            U.fail(429, 'rate_limited', '요청이 너무 잦습니다. 잠시 뒤에 다시 하세요.', { retryAfter: retry });
        }
    }
    router.param('lid', (req, res, next, lid) => U.LID_RE.test(lid) ? next() : res.status(404).json({ error: 'not_found', message: '수업이 없습니다.' }));

    // sendBeacon 은 헤더를 못 붙이므로 heartbeat 만 본문 pass 를 헤더로 옮겨 auth 에 넘긴다.
    const bodyPass = (req, res, next) => {
        if (!req.get('X-Class-Pass') && typeof req.body?.pass === 'string') req.headers['x-class-pass'] = req.body.pass;
        next();
    };

    // POST /lessons/:lid/heartbeat  body {page, hidden, leaving}
    router.post('/lessons/:lid/heartbeat', bodyPass, auth.student(), wrap(async (req, res) => {
        const s = req.student, lid = req.params.lid, t = now(), b = req.body || {};
        await rate(`${s.rid}:${s.no}`, 'hb', RATE.heartbeatPerMin, 60);
        await guard(fb, lid, s.rid, now());
        const leaving = b.leaving === true;
        const page = Number.isInteger(b.page) && b.page >= 0 && b.page <= 999 ? b.page : null;
        const doc = { no: s.no, sid: s.sid, seenAt: leaving ? 0 : t, left: leaving, hidden: !leaving && b.hidden === true, at: t };
        if (!leaving && b.noImg === true) doc.noImg = true;   // 학생 화면에 자료 그림이 안 떴다
        if (page !== null) doc.page = page;
        await fb.set(sub(lid, 'people', String(s.no)), doc);
        res.json({ ok: true, at: t });
    }));

    // POST /lessons/:lid/hand  body {signal: hand|done|help|none} (옛 up 값도 받는다)
    router.post('/lessons/:lid/hand', auth.student(), wrap(async (req, res) => {
        const s = req.student, lid = req.params.lid, t = now();
        await rate(`${s.rid}:${s.no}`, 'hand', RATE.handPerMin, 60);
        const l = await guard(fb, lid, s.rid, now());
        const hasSignal = Object.prototype.hasOwnProperty.call(req.body || {}, 'signal');
        const signal = hasSignal ? req.body.signal : req.body?.up === false ? 'none' : 'hand';
        U.check(['hand', 'done', 'help', 'none'].includes(signal), 400, 'bad_signal', '알맞은 신호를 골라 주세요.');
        const up = signal !== 'none';
        // 번호 주인 확인과 쓰기를 한 트랜잭션으로: 번호를 넘기는 순간 늦게 도착한 옛 학생의 신호가 새 학생 것으로 남지 않게(아스트라 R3-7)
        if (up) await fb.runTransaction(async tx => {
            const seat = (await tx.get(`class_rooms/${s.rid}/access/now`))?.seats?.[String(s.no)];
            U.check(seat && seat.sid === s.sid, 401, 'pass_revoked', '번호가 바뀌었어요. 코드를 다시 넣어 주세요.');
            tx.set(sub(lid, 'hands', s.sid), { no: s.no, at: t, ...(hasSignal ? { signal } : {}) });
        });
        else await fb.delete(sub(lid, 'hands', s.sid));
        res.json({ ok: true, up, signal, at: t, lesson: l.status });
    }));

    return router;
}

module.exports = { createRouter, RATE };
