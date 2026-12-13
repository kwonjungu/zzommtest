'use strict';
// 질문, 설문, 투표 — 설계서 7-2, 6장(class_lessons/{lid}/polls/{pid}).
// - 문항 문서(Firestore)에는 문제와 보기, 상태, 교사가 공개한 뒤의 집계만 둔다. 학생 원표는 class: Redis 에만 둔다.
// - 학생은 첫 답만 인정한다(바꾸기 없음). 공개 전에는 학생 응답에 집계나 다른 학생 답을 담지 않는다.
// - 쓰기는 모두 서버가 한다. 수업 쓰기 확인은 lessons.assertLessonWritable(fb, lid, rid, now) 모양의 lessonGuard.
const express = require('express');
const U = require('./shared/util');
const { K, incrEx } = require('./shared/redis');
const { assertLessonWritable, assertConsent } = require('./lessons');

const KINDS = ['choice', 'ox', 'short'];
const LIMIT = { question: 80, option: 40, options: 6, short: 30, perLesson: 50, revealAnswers: 60 };
const RATE = { answerPerMin: 20, createPerMin: 20 };
const KEEP_SEC = 31 * 86400;          // 수업 자료 30일 + 하루
const PID_RE = /^p[a-z0-9]{14}$/;

const lessonPath = lid => `class_lessons/${lid}`;
const pollPath = (lid, pid) => `class_lessons/${lid}/polls/${pid}`;
const voteKey = (lid, pid) => `class:poll:${lid}:${pid}`;   // 해시: '#status' open|closed, '#kind', '#n' 보기 수, 'v:<sid>' 답, 'c:<i>' 보기별 수

// 한 표(원자): 닫혔으면 -1, 이미 냈으면 -2, 받으면 1. 보기형은 c:<i> 를 하나 올린다.
// KEYS[1]=원표 해시, ARGV[1]=sid, ARGV[2]=답(보기 번호 또는 짧은 답), ARGV[3]=보기형이면 '1'
const LUA_VOTE = `-- zz:class_poll_vote
if redis.call('HGET', KEYS[1], '#status') ~= 'open' then return -1 end
if redis.call('HEXISTS', KEYS[1], 'v:' .. ARGV[1]) == 1 then return -2 end
redis.call('HSET', KEYS[1], 'v:' .. ARGV[1], ARGV[2])
if ARGV[3] == '1' then redis.call('HINCRBY', KEYS[1], 'c:' .. ARGV[2], 1) end
return 1`;

const OX = ['O', 'X'];

// 원표 해시에서 집계를 만든다(교사 화면과 공개용). 짧은 답은 같은 글을 하나로 묶어 수를 센다(누가 냈는지는 담지 않는다).
function tally(h, poll) {
    const n = poll.kind === 'short' ? 0 : (poll.options || OX).length;
    const counts = Array.from({ length: n }, (_, i) => Number(h?.[`c:${i}`] || 0));
    const vals = Object.entries(h || {}).filter(([f]) => f.startsWith('v:')).map(([, v]) => String(v));
    const out = { total: vals.length, counts };
    if (poll.kind === 'short') {
        const m = new Map();
        for (const v of vals) { const k = v.trim(); if (k) m.set(k, (m.get(k) || 0) + 1); }
        out.answers = [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, LIMIT.revealAnswers).map(([text, count]) => ({ text, count }));
    }
    return out;
}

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
        if (n > max) U.fail(429, 'rate_limited', '요청이 너무 잦습니다. 잠시 뒤에 다시 하세요.', { retryAfter: Math.max(1, Math.ceil(((w + 1) * windowSec * 1000 - now()) / 1000)) });
    }
    router.param('lid', (req, res, next, lid) => U.LID_RE.test(lid) ? next() : res.status(404).json({ error: 'not_found', message: '수업이 없습니다.' }));
    router.param('pid', (req, res, next, pid) => PID_RE.test(pid) ? next() : res.status(404).json({ error: 'not_found', message: '문항이 없습니다.' }));

    // 교사: 이 수업의 반 주인이고 지금 판 동의를 했는지
    async function ownLesson(req) {
        const lesson = await fb.get(lessonPath(req.params.lid));
        U.check(lesson, 404, 'not_found', '수업이 없습니다.');
        const room = await fb.get(`class_rooms/${lesson.rid}`);
        U.check(room && room.owner === req.teacher.uid, 403, 'not_owner', '이 반의 선생님만 할 수 있습니다.');
        await assertConsent(fb, req.teacher.uid);
        return lesson;
    }
    async function loadPoll(lid, pid) {
        const p = await fb.get(pollPath(lid, pid));
        U.check(p, 404, 'not_found', '문항이 없습니다.');
        return p;
    }

    // 교사: 문항 만들기. body {kind, question, options?}
    router.post('/lessons/:lid/polls', auth.teacher(), wrap(async (req, res) => {
        const lid = req.params.lid, b = req.body || {};
        const lesson = await ownLesson(req);
        await rate(req.teacher.uid, 'pollnew', RATE.createPerMin, 60);
        await guard(fb, lid, lesson.rid, now());
        const kind = b.kind;
        U.check(KINDS.includes(kind), 400, 'bad_kind', '문항 종류는 선택형, OX, 짧은 답 가운데 하나예요.');
        const question = U.str(b.question, LIMIT.question);
        U.check(question, 400, 'bad_question', '질문을 적어 주세요.');
        let options;
        if (kind === 'choice') {
            U.check(Array.isArray(b.options), 400, 'bad_options', '보기를 적어 주세요.');
            options = b.options.map(o => U.str(o, LIMIT.option)).filter(Boolean);
            U.check(options.length >= 2 && options.length <= LIMIT.options, 400, 'bad_options', `보기는 2개에서 ${LIMIT.options}개까지예요.`);
        } else if (kind === 'ox') options = OX.slice();
        const t = now(), pid = U.newId('p');
        const countKey = `class:pollcount:${lid}`;
        const vKey = voteKey(lid, pid);
        const pollKeys = { [countKey]: 1, [vKey]: 1 };
        // 수업 키 인덱스가 아직 없는 구버전 테스트 환경에서도 Team12 키 형식을 사용한다.
        const lessonKeyIndex = K.lessonKeys ? K.lessonKeys(lid) : `class:lessonkeys:${lid}`;
        // 인덱스 등록에 실패하면 카운터나 원표를 만들지 않는다.
        await redis.hset(K.roomKeys(lesson.rid), pollKeys);
        await redis.hset(lessonKeyIndex, pollKeys);
        // 수업당 문항 수 상한(문서 수와 Redis 키 수를 묶어 둔다)
        const cnt = Number(await redis.incr(countKey));
        if (cnt === 1) await redis.expire(countKey, KEEP_SEC);
        U.check(cnt <= LIMIT.perLesson, 409, 'poll_limit', `한 수업에 문항은 ${LIMIT.perLesson}개까지예요.`);
        const doc = { kind, question, status: 'open', shown: false, createdAt: t, ...(options ? { options } : {}) };
        await redis.hset(vKey, { '#status': 'open', '#kind': kind, '#n': String(options ? options.length : 0) });
        await redis.expire(vKey, KEEP_SEC);
        await fb.set(pollPath(lid, pid), doc);
        res.status(201).json({ pid, poll: doc });
    }));

    // 학생: 답하기. body {choice} 또는 {text}. 첫 답만, 응답에는 접수 여부만(집계 없음)
    router.post('/lessons/:lid/polls/:pid/answer', auth.student(), wrap(async (req, res) => {
        const s = req.student, { lid, pid } = req.params, b = req.body || {};
        await rate(`${s.rid}:${s.no}`, 'pollans', RATE.answerPerMin, 60);
        await guard(fb, lid, s.rid, now());
        const poll = await loadPoll(lid, pid);
        U.check(poll.status === 'open', 409, 'poll_closed', '이미 마감된 문항이에요.');
        let val, isChoice;
        if (poll.kind === 'short') {
            val = U.str(b.text, LIMIT.short);
            U.check(val, 400, 'bad_answer', '답을 적어 주세요.');
            isChoice = '0';
        } else {
            const n = (poll.options || OX).length;
            U.check(Number.isInteger(b.choice) && b.choice >= 0 && b.choice < n, 400, 'bad_answer', '보기를 골라 주세요.');
            val = String(b.choice); isChoice = '1';
        }
        let r;
        try { r = Number(await redis.eval(LUA_VOTE, [voteKey(lid, pid)], [s.sid, val, isChoice])); }
        catch { U.fail(503, 'redis_down', '잠시 쓸 수 없습니다(저장소 장애).'); }
        U.check(r !== -1, 409, 'poll_closed', '이미 마감된 문항이에요.');
        U.check(r !== -2, 409, 'already_answered', '이미 답했어요. 첫 답만 셉니다.');
        res.json({ ok: true, accepted: true });
    }));

    // 학생: 내 답(새로 고침 뒤 화면 되살리기). 다른 학생 답과 집계는 주지 않는다
    router.get('/lessons/:lid/polls/:pid/mine', auth.student(), wrap(async (req, res) => {
        const s = req.student, { lid, pid } = req.params;
        const lesson = await fb.get(lessonPath(lid));
        U.check(lesson && lesson.rid === s.rid, 404, 'not_found', '수업이 없습니다.');
        const poll = await loadPoll(lid, pid);
        const v = await redis.hget(voteKey(lid, pid), `v:${s.sid}`);
        const answered = v !== null && v !== undefined;
        const out = { answered };
        if (answered) out[poll.kind === 'short' ? 'text' : 'choice'] = poll.kind === 'short' ? String(v) : Number(v);
        res.json(out);
    }));

    // 교사: 지금까지의 집계(공개 전에도 교사 화면에서만 본다 — Firestore 에 쓰지 않으므로 학생은 못 읽는다)
    router.get('/lessons/:lid/polls/:pid/tally', auth.teacher(), wrap(async (req, res) => {
        const { lid, pid } = req.params;
        await ownLesson(req);
        const poll = await loadPoll(lid, pid);
        res.json(tally(await redis.hgetall(voteKey(lid, pid)), poll));
    }));

    // 교사: 마감(더 받지 않음, 공개는 따로)
    router.post('/lessons/:lid/polls/:pid/close', auth.teacher(), wrap(async (req, res) => {
        const { lid, pid } = req.params;
        await ownLesson(req);
        await loadPoll(lid, pid);
        await redis.hset(voteKey(lid, pid), { '#status': 'closed' });
        await fb.update(pollPath(lid, pid), { status: 'closed', closedAt: now() });
        res.json({ ok: true });
    }));

    // 교사: 결과 공개(마감도 함께). 이때 처음으로 집계를 문항 문서에 적는다
    router.post('/lessons/:lid/polls/:pid/reveal', auth.teacher(), wrap(async (req, res) => {
        const { lid, pid } = req.params;
        await ownLesson(req);
        const poll = await loadPoll(lid, pid);
        await redis.hset(voteKey(lid, pid), { '#status': 'closed' });
        const result = tally(await redis.hgetall(voteKey(lid, pid)), poll);
        const t = now();
        await fb.update(pollPath(lid, pid), { status: 'closed', shown: true, result, closedAt: poll.closedAt || t, shownAt: t });
        res.json({ ok: true, result });
    }));

    return router;
}

module.exports = { createRouter, tally, LIMIT, KINDS, PID_RE, voteKey, LUA_VOTE };
