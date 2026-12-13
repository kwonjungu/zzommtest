'use strict';
// 수업 열기, 상태 바꾸기, 닫기, 3시간 자동 닫기, 수업 토큰(설계서 5-3, 6장, 7-4)
// 쭘 lib/zzoom/routes.js 의 guarded 트랜잭션과 ALLOW 상태표를 수업용으로 옮겼다.
const express = require('express');
const U = require('./shared/util');
const { K, incrEx } = require('./shared/redis');
const { claimsFor } = require('./shared/tokens');

const AUTO_CLOSE_MS = 3 * 3600000;   // 연 뒤 3시간(설계서 13장)
const MIN_PAGE = 1, MAX_PAGE = 200;   // 쪽은 1부터(판서 public/shapes.js LIMIT.pageMax 와 같은 기준)
const MODES = ['shared', 'mine'];
const RATE = { statePerSec: 10, tokenPerMin: 10, openPerMin: 6 };

const lessonPath = lid => `class_lessons/${lid}`;
const roomPath = rid => `class_rooms/${rid}`;
const accessPath = rid => `class_rooms/${rid}/access/now`;

// 수업이 지금 쓸 수 있는 상태인지 순수하게 판정한다(읽기만). 다른 모듈이 트랜잭션 안에서 tx.get 으로 불러도 된다.
// 돌려주는 값: { lesson, access, expired }. 쓸 수 없으면 ClassError 를 던진다(자동 닫기 처리는 하지 않음).
async function readLessonGate(get, lid, rid, now) {
    U.check(U.LID_RE.test(String(lid)), 404, 'not_found', '수업이 없습니다.');
    const lesson = await get(lessonPath(lid));
    U.check(lesson, 404, 'not_found', '수업이 없습니다.');
    U.check(!rid || lesson.rid === rid, 403, 'other_room', '다른 반의 수업입니다.');
    const access = await get(accessPath(lesson.rid));
    const expired = lesson.status !== 'ended' && Number(lesson.closeAt) <= now;
    return { lesson, access, expired };
}

// 자동 닫기 시각이 지난 수업을 닫는 쓰기(트랜잭션 tx 에 얹는다)
function endWrites(tx, lid, lesson, access, at) {
    tx.update(lessonPath(lid), { status: 'ended', closedAt: at });
    if (access && access.liveLid === lid) tx.update(accessPath(lesson.rid), { liveLid: '' });
}

// 다른 모듈(판서, 채팅, heartbeat 등)이 쓰기 전에 부르는 문지기.
// status live, closeAt 안 지남, 권한 문서 liveLid 일치를 확인한다. 자동 닫기가 지난 수업은 여기서 ended 로 바꾸고 거절한다.
async function assertLessonWritable(fb, lid, rid, now = Date.now()) {
    const g = await readLessonGate(p => fb.get(p), lid, rid, now);
    if (g.expired) {
        await fb.runTransaction(async tx => {
            const l = await tx.get(lessonPath(lid));
            const a = await tx.get(accessPath(g.lesson.rid));
            if (l && l.status !== 'ended' && Number(l.closeAt) <= now) endWrites(tx, lid, l, a, Number(l.closeAt));
        });
        U.fail(409, 'lesson_closed', '수업이 끝났습니다.');
    }
    U.check(g.lesson.status === 'live', 409, g.lesson.status === 'ended' ? 'lesson_closed' : 'lesson_not_live', g.lesson.status === 'ended' ? '수업이 끝났습니다.' : '수업이 아직 시작되지 않았습니다.');
    U.check(g.access && g.access.liveLid === lid, 409, 'lesson_closed', '수업이 끝났습니다.');
    return g.lesson;
}

// 교사 쓰기 경로마다 지금 판의 개인정보 동의를 했는지 본다(감사 F6, 설계서 5-1: 판 번호가 오르면 다시 받는다).
// CONSENT_VER 는 lib/rooms.js 가 단일 기준. 늦게 불러와 순환을 피한다.
async function assertConsent(fb, uid) {
    const { CONSENT_VER } = require('./rooms');
    const t = uid ? await fb.get(`class_teachers/${uid}`) : null;
    U.check(t && t.consentVer === CONSENT_VER, 403, 'consent_required', '개인정보 수집 동의를 먼저 해 주세요.');
}

// 자동 닫기 시각이 지났는데 아직 ended 가 아니면 닫는다(쓰기 없이 읽기만 하는 경로에서도 상태를 바로잡는다)
async function closeIfExpired(fb, lid, now) {
    await fb.runTransaction(async tx => {
        const l = await tx.get(lessonPath(lid));
        if (!l || l.status === 'ended' || !(Number(l.closeAt) <= now)) return;
        const a = await tx.get(accessPath(l.rid));
        endWrites(tx, lid, l, a, Number(l.closeAt));
    });
}

function createRouter({ fb, redis, auth, storage, now = Date.now }) {
    const router = express.Router();
    router.use(express.json({ limit: '256kb' }));

    const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
    // 맞춤 토큰 uid 는 씨앗으로 고정한다(rooms.js 의 tokenUid 와 같은 규칙, 감사 F10, 2차 N5). 토큰마다 인증 사용자가 쌓이지 않게
    async function issueFixed(seed, claims) {
        const { tokenUid } = require('./rooms');
        return { token: await fb.createCustomToken(tokenUid(seed), claims), until: claims.until };
    }
    async function rate(id, bucket, max, windowSec) {
        const w = Math.floor(now() / (windowSec * 1000));
        let n;
        try { n = await incrEx(redis, K.rl(id, bucket, w), windowSec + 1); }
        catch { U.fail(503, 'redis_down', '잠시 쓸 수 없습니다(저장소 장애).'); }
        if (n > max) U.fail(429, 'rate_limited', '요청이 너무 잦습니다. 잠시 뒤에 다시 하세요.', { retryAfter: windowSec });
    }
    // 수업의 반 주인인지(교사). 수업과 반 문서를 함께 돌려준다.
    async function ownLesson(req) {
        const lid = req.params.lid;
        U.check(U.LID_RE.test(lid), 404, 'not_found', '수업이 없습니다.');
        const lesson = await fb.get(lessonPath(lid));
        U.check(lesson, 404, 'not_found', '수업이 없습니다.');
        const room = await fb.get(roomPath(lesson.rid));
        U.check(room && room.owner === req.teacher.uid, 403, 'not_owner', '이 반의 선생님만 할 수 있습니다.');
        await assertConsent(fb, req.teacher.uid);
        return { lid, lesson, room };
    }

    router.param('rid', (req, res, next, rid) => U.RID_RE.test(rid) ? next() : res.status(404).json({ error: 'not_found', message: '반이 없습니다.' }));

    // 수업 열기: 반당 진행 수업 하나. 앞 수업이 자동 닫기 시각을 넘겼으면 닫고 새로 연다.
    router.post('/rooms/:rid/lessons', auth.teacher(), auth.ownRoom(), wrap(async (req, res) => {
        const rid = req.params.rid, t = now();
        await assertConsent(fb, req.teacher.uid);
        await rate(req.teacher.uid, 'lesson_open', RATE.openPerMin, 60);
        const mode = MODES.includes(req.body?.mode) ? req.body.mode : 'shared';
        const lid = U.newLid();
        const lesson = {
            rid, status: 'live', page: 1, locks: { draw: false, chat: false }, attention: false, shownSid: '', mode,
            step: null, stepVer: 0, revealed: [], asked: {},   // 수업 진행(lib/plan.js, T03 D-T03-4). page 는 step.pageNo 와 같게 유지
            openedAt: t, closeAt: t + AUTO_CLOSE_MS, closedAt: 0
        };
        const busy = lidNow => res.status(409).json({ error: 'lesson_live', message: '이미 진행 중인 수업이 있습니다.', lid: lidNow });
        // 진행 중인 수업이 있으면 준비함을 옮기기 전에 알린다(최종 판단은 아래 트랜잭션)
        const was = await fb.get(accessPath(rid)), wasLesson = was?.liveLid && await fb.get(lessonPath(was.liveLid));
        if (wasLesson && wasLesson.status !== 'ended' && Number(wasLesson.closeAt) > t) return busy(was.liveLid);
        // 다음 수업 준비함(lib/prep.js): 그림만 먼저 복사해 두고, 아래 트랜잭션에서 수업 열기와 함께 한 번에 옮긴다.
        // 실패해도 수업은 열고 prep.error 로 알린다(준비함은 그대로 남는다). 응답의 prep 은 옮긴 것이 있을 때만 붙인다
        let prep = null, taken = null;
        try {
            taken = await require('./prep').takePrep({ fb, storage, now }, rid, lid, { keep: req.body?.keepPrep === true });
            if (taken?.info.moved) prep = taken.info;
        } catch (e) {
            if (e.code === 'prep_moving') throw e;   // 다른 창이 같은 준비함으로 여는 중: 빈 수업을 따로 열지 않는다
            console.warn('[class] 준비함 옮기기 실패:', e.code || '', e.message);
            prep = { moved: 0, error: 'prep_failed', message: '준비함을 가져오지 못했어요. 준비함은 그대로 있어요.' };
        }
        let out;
        try { out = await fb.runTransaction(async tx => {
            const access = await tx.get(accessPath(rid));
            let prev = null;
            if (access && access.liveLid) prev = await tx.get(lessonPath(access.liveLid));
            if (prev && prev.status !== 'ended' && Number(prev.closeAt) > t) return { conflict: access.liveLid };
            await taken?.read(tx);   // 읽기는 쓰기보다 먼저
            if (prev && prev.status !== 'ended') {
                endWrites(tx, access.liveLid, prev, null, Number(prev.closeAt));   // 권한 문서는 아래에서 새 lid 로 덮는다
            }
            tx.set(lessonPath(lid), lesson);
            taken?.write(tx);
            if (access) tx.update(accessPath(rid), { liveLid: lid });
            else tx.set(accessPath(rid), { liveLid: lid, seats: {} });
            return { lid };
        }); } catch (e) {
            // 열렸는데 답만 끊겼을 수 있다. 수업이 있으면 열린 것으로 본다. 확인도 못 하면 아무것도 지우지 않는다(열린 수업의 자료를 지우지 않게)
            const open = await fb.get(lessonPath(lid)).then(x => !!x, () => null);
            if (open === false) await taken?.failed();
            if (!open) throw e;
            out = { lid };
        }
        if (out.conflict) { await taken?.failed(); return busy(out.conflict); }
        await taken?.opened();
        res.status(201).json({ lid, lesson, ...(prep ? { prep } : {}) });
    }));

    // 반 주인 교사가 최근 30일 동안 끝낸 수업만 돌아본다. 학생별 답과 개인정보는 목록에 싣지 않는다.
    router.get('/rooms/:rid/lessons/recent', auth.teacher(), auth.ownRoom(), wrap(async (req, res) => {
        const cutoff = now() - 30 * 86400000;
        const listed = await fb.query('class_lessons', { where: [['rid', '==', req.params.rid]], limit: 200 });
        const rows = (listed || []).filter(x => x.data?.status === 'ended' && Number(x.data.closedAt || x.data.openedAt) >= cutoff)
            .sort((a, b) => Number(b.data.closedAt || b.data.openedAt) - Number(a.data.closedAt || a.data.openedAt))
            .slice(0, 10)
            .map(x => ({ lid: x.id, openedAt: Number(x.data.openedAt) || 0, closedAt: Number(x.data.closedAt) || 0, page: Number(x.data.page) || 1 }));
        res.json({ lessons: rows, cutoff });
    }));

    // 상태 바꾸기(교사): 지금 쪽, 잠금, 모두 주목, 판서 방식, 띄운 학생
    router.post('/lessons/:lid/state', auth.teacher(), wrap(async (req, res) => {
        const { lid, lesson } = await ownLesson(req);
        await rate(req.teacher.uid, 'lesson_state', RATE.statePerSec, 1);
        const b = req.body || {}, patch = {};
        if (b.page !== undefined) { U.check(Number.isInteger(b.page) && b.page >= MIN_PAGE && b.page <= MAX_PAGE, 400, 'bad_page', `쪽은 ${MIN_PAGE}~${MAX_PAGE} 입니다.`); patch.page = b.page; }
        if (b.locks !== undefined) {
            U.check(b.locks && typeof b.locks === 'object', 400, 'bad_locks', '잠금 값이 올바르지 않습니다.');
            const locks = { ...lesson.locks };
            for (const k of ['draw', 'chat']) if (b.locks[k] !== undefined) { U.check(typeof b.locks[k] === 'boolean', 400, 'bad_locks', '잠금 값이 올바르지 않습니다.'); locks[k] = b.locks[k]; }
            patch.locks = locks;
        }
        if (b.attention !== undefined) { U.check(typeof b.attention === 'boolean', 400, 'bad_attention', '주목 값이 올바르지 않습니다.'); patch.attention = b.attention; }
        if (b.mode !== undefined) { U.check(MODES.includes(b.mode), 400, 'bad_mode', '판서 방식이 올바르지 않습니다.'); patch.mode = b.mode; }
        if (b.shownSid !== undefined) { U.check(b.shownSid === '' || U.SID_RE.test(b.shownSid), 400, 'bad_shown', '띄울 학생이 올바르지 않습니다.'); patch.shownSid = b.shownSid; }
        // 지금 학생에게 띄운 퀴즈 회차 {qid, runId, mode}. null 이면 퀴즈를 내린다. 그 반의 회차만 받는다
        if (b.quiz !== undefined) {
            if (b.quiz === null) patch.quiz = null;
            else {
                const q = b.quiz || {};
                U.check(U.ID_RE.test(String(q.qid || '')) && U.ID_RE.test(String(q.runId || '')) && ['live', 'self'].includes(q.mode), 400, 'bad_quiz', '퀴즈 값이 올바르지 않습니다.');
                U.check(await fb.get(`class_rooms/${lesson.rid}/quizzes/${q.qid}/runs/${q.runId}`), 404, 'not_found', '퀴즈 회차가 없습니다.');
                patch.quiz = { qid: q.qid, runId: q.runId, mode: q.mode };
            }
        }
        U.check(Object.keys(patch).length, 400, 'empty', '바꿀 값이 없습니다.');
        const t = now();
        const result = await fb.runTransaction(async tx => {
            const g = await readLessonGate(p => tx.get(p), lid, lesson.rid, t);
            if (g.expired) { endWrites(tx, lid, g.lesson, g.access, Number(g.lesson.closeAt)); return { closed: true }; }
            if (g.lesson.status !== 'live' || !g.access || g.access.liveLid !== lid) return { closed: true };
            tx.update(lessonPath(lid), patch);
            return { lesson: { ...g.lesson, ...patch } };
        });
        U.check(!result.closed, 409, 'lesson_closed', '수업이 끝났습니다.');
        res.json({ lid, lesson: result.lesson });
    }));

    // 닫기(교사): 권한 문서 liveLid 를 비워 기존 토큰의 수업 읽기도 바로 막는다. 이미 닫혔으면 그대로 성공.
    router.post('/lessons/:lid/close', auth.teacher(), wrap(async (req, res) => {
        const { lid, lesson } = await ownLesson(req);
        const t = now();
        await fb.runTransaction(async tx => {
            const l = await tx.get(lessonPath(lid));
            const a = await tx.get(accessPath(lesson.rid));
            if (!l) return;   // 그 사이 지워졌으면 할 일 없음(감사 F11)
            if (l.status !== 'ended') tx.update(lessonPath(lid), { status: 'ended', closedAt: Math.min(t, Number(l.closeAt) || t) });
            if (a && a.liveLid === lid) tx.update(accessPath(lesson.rid), { liveLid: '' });
        });
        res.json({ lid, status: 'ended' });
    }));

    // 교사 수업 토큰. 교사는 끝난 수업도 돌아볼 수 있다(설계서 5-3, 규칙 clLTeacher 는 liveLid 를 보지 않음).
    // 그래서 until 을 수업 닫힘 시각으로 자르지 않는다(1시간, 50분마다 갱신). 쓰기는 서버가 따로 막는다.
    router.post('/lessons/:lid/teacher-token', auth.teacher(), wrap(async (req, res) => {
        const { lid, lesson } = await ownLesson(req);
        await rate(req.teacher.uid, 'lesson_token', RATE.tokenPerMin, 60);
        const t = now();
        let status = lesson.status;
        if (status !== 'ended' && Number(lesson.closeAt) <= t) { await closeIfExpired(fb, lid, t); status = 'ended'; }
        const claims = claimsFor({ role: 'teacher', rid: lesson.rid, lid, now: t });
        res.json({ lid, status, review: status === 'ended', ...(await issueFixed('teacher:' + req.teacher.uid + ':' + lesson.rid, claims)) });
    }));

    // 학생 수업 토큰: 자기 반의 진행 수업이고, 권한 문서의 그 번호 ver 와 sid 가 출입증과 같을 때만
    // 비싼 출입증 확인보다 횟수를 먼저 센다(감사 2차 N6). 출입증 해시 단위
    const passRateFirst = wrap(async (req, res, next) => {
        await rate(U.sha256('pass:' + String(req.get('X-Class-Pass') || '')).slice(0, 24), 'lesson_token', RATE.tokenPerMin, 60);
        next();
    });
    router.post('/lessons/:lid/token', passRateFirst, auth.student(), wrap(async (req, res) => {
        const s = req.student, lid = req.params.lid;
        const live = await assertLessonWritable(fb, lid, s.rid, now());
        const access = await fb.get(accessPath(s.rid));
        const seat = access && access.seats && access.seats[String(s.no)];
        U.check(seat && Number(seat.ver) === Number(s.ver) && seat.sid === s.sid, 401, 'pass_revoked', '출입증이 바뀌었습니다. 코드를 다시 넣어 주세요.');
        const claims = claimsFor({ role: 'student', rid: s.rid, no: s.no, sid: s.sid, ver: s.ver, lid, lessonCloseAt: Number(live.closeAt), now: now() });
        res.json({ lid, ...(await issueFixed(s.sid, claims)) });
    }));

    // 오류 응답(ClassError 와 JSON 해석 오류)
    router.use((err, req, res, next) => {
        if (err instanceof U.ClassError) {
            if (err.status === 429 && err.extra?.retryAfter) res.set('Retry-After', String(err.extra.retryAfter));
            return res.status(err.status).json({ error: err.code, message: err.message, ...(err.extra && err.status !== 429 ? err.extra : {}) });
        }
        if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'bad_json', message: '요청 형식이 올바르지 않습니다.' });
        next(err);
    });
    return router;
}

module.exports = { createRouter, assertLessonWritable, readLessonGate, assertConsent, closeIfExpired, AUTO_CLOSE_MS };
