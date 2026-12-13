'use strict';
// 질문, 설문, 투표 — 설계서 7-2, 6장(class_lessons/{lid}/polls/{pid}).
// - 문항 문서(Firestore)에는 문제와 보기, 상태, 교사가 공개한 뒤의 집계만 둔다. 학생 원표는 class: Redis 에만 둔다.
// - 학생은 첫 답만 인정한다(바꾸기 없음). 공개 전에는 학생 응답에 집계나 다른 학생 답을 담지 않는다.
// - 쓰기는 모두 서버가 한다. 수업 쓰기 확인은 lessons.assertLessonWritable(fb, lid, rid, now) 모양의 lessonGuard.
// - 준비와 출제를 나눈다(아스트라 T03 D-T03-5): 준비한 질문은 class_lessons/{lid}/drafts/{qid}(교사만 읽음)에 두고,
//   그 차례가 되면 publishDraft 가 polls/{pid}(학생 읽기)로 낸다. 낸 적 없는 질문은 학생이 읽을 수 있는 곳에 없다.
// - 짧은 답 원문은 교사만 먼저 본다(/tally). 학생 전체에는 교사가 고른 답(picks)만 공개한다.
// - 원표 값 앞에 'a:' 를 붙여 저장한다. Upstash 는 JSON 처럼 보이는 값('null', '[1,2]')을 풀어서 돌려주기 때문(감사 AUD-C L4).
// - 원표 해시를 만들거나 닫을 때 HSET 과 EXPIRE 를 Lua 하나로 묶는다(감사 AUD-C L5: 수명 없는 키가 남지 않게).
const express = require('express');
const U = require('./shared/util');
const { K, incrEx } = require('./shared/redis');
const { assertLessonWritable, assertConsent } = require('./lessons');

const KINDS = ['choice', 'ox', 'short'];
const LIMIT = { question: 80, option: 40, options: 6, short: 30, perLesson: 50, revealAnswers: 60, drafts: 50, picks: 20 };
const RATE = { answerPerMin: 20, createPerMin: 20, activityPerMin: 60, tallyPerMin: 60 };
const KEEP_SEC = 31 * 86400;          // 수업 자료 30일 + 하루
const PID_RE = /^p[a-z0-9]{14}$/;
const QID_RE = /^q[a-z0-9]{14}$/;
const VAL_PREFIX = 'a:';
const UNSURE_VALUE = '__zzoom_unsure__not_a_student_answer__';
const CLAIM_MS = 30000;   // '내는 중' 표시가 이보다 오래되면 죽은 요청이 남긴 것으로 보고 다시 잡는다(감사 C M1)
const stuck = (d, t) => !!d?.publishing && t - Number(d.publishing) >= CLAIM_MS;

const lessonPath = lid => `class_lessons/${lid}`;
const pollPath = (lid, pid) => `class_lessons/${lid}/polls/${pid}`;
const draftPath = (lid, qid) => `class_lessons/${lid}/drafts/${qid}`;
const countKey = lid => `class:pollcount:${lid}`;
const voteKey = (lid, pid) => `class:poll:${lid}:${pid}`;   // 해시: '#status' open|closed, '#kind', '#n' 보기 수, 'v:<sid>' 답, 'c:<i>' 보기별 수

// 한 표(원자): 닫혔으면 -1, 이미 냈으면 -2, 받으면 1. 보기형은 c:<i> 를 하나 올린다.
// KEYS[1]=원표 해시, ARGV[1]=sid, ARGV[2]=저장할 답('a:' 붙임), ARGV[3]=보기형이면 보기 번호, 아니면 ''
const LUA_VOTE = `-- zz:class_poll_vote
if redis.call('HGET', KEYS[1], '#status') ~= 'open' then return -1 end
if redis.call('HEXISTS', KEYS[1], 'v:' .. ARGV[1]) == 1 then return -2 end
redis.call('HSET', KEYS[1], 'v:' .. ARGV[1], ARGV[2])
if ARGV[3] ~= '' then redis.call('HINCRBY', KEYS[1], 'c:' .. ARGV[3], 1) end
return 1`;
// 원표 열기(원자): 상태, 종류, 보기 수를 적고 수명을 한 번에 건다. KEYS[1]=원표, ARGV=[수명초, 종류, 보기 수]
const LUA_OPEN = `-- zz:class_poll_open
redis.call('HSET', KEYS[1], '#status', 'open', '#kind', ARGV[2], '#n', ARGV[3])
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
return 1`;
// 원표 닫기(원자): 키가 수명으로 사라졌어도 새로 만들면서 수명을 함께 건다. KEYS[1]=원표, ARGV[1]=수명초
const LUA_CLOSE = `-- zz:class_poll_close
redis.call('HSET', KEYS[1], '#status', 'closed')
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
return 1`;
// 수업당 문항 수(원자): 첫 증가 때 수명. KEYS[1]=장부, ARGV[1]=수명초
const LUA_COUNT = `-- zz:class_poll_count
local n = redis.call('INCR', KEYS[1])
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
return n`;

// 원표 값 읽기: 'a:' 를 떼고 문자열로. 옛 값(접두 없음)이나 Upstash 가 풀어 준 값도 견딘다
function unval(v) {
    if (v === null || v === undefined) return null;
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    return s.startsWith(VAL_PREFIX) ? s.slice(VAL_PREFIX.length) : s;
}

const OX = ['O', 'X'];

// 원표 해시에서 집계를 만든다(교사 화면과 공개용). 짧은 답은 같은 글을 하나로 묶어 수를 센다(누가 냈는지는 담지 않는다).
function tally(h, poll) {
    const n = poll.kind === 'short' ? 0 : (poll.options || OX).length;
    const counts = Array.from({ length: n }, (_, i) => Number(h?.[`c:${i}`] || 0));
    const vals = Object.entries(h || {}).filter(([f]) => f.startsWith('v:')).map(([, v]) => unval(v));
    const unsure = vals.filter(v => v === UNSURE_VALUE).length;
    const out = { total: vals.length, counts, ...(unsure ? { unsure } : {}) };
    if (poll.kind === 'short') {
        const m = new Map();
        for (const v of vals) { if (v === UNSURE_VALUE) continue; const k = v.trim(); if (k) m.set(k, (m.get(k) || 0) + 1); }
        out.answers = [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, LIMIT.revealAnswers).map(([text, count]) => ({ text, count }));
    }
    return out;
}

// 공개용 결과: 짧은 답은 교사가 고른 답(picks)만 담는다. 고르지 않으면 답 목록 없이 수만 공개한다
function publicResult(full, poll, picks) {
    const out = { total: Math.max(0, Number(full.total) - (Number(full.unsure) || 0)), counts: full.counts || [] };
    if (poll.kind !== 'short') return out;
    const chosen = new Set((Array.isArray(picks) ? picks : []).map(x => U.str(x, LIMIT.short)).filter(Boolean).slice(0, LIMIT.picks));
    out.answers = (full.answers || []).filter(a => chosen.has(a.text));
    return out;
}

function serverFail() { U.fail(503, 'redis_down', '잠시 쓸 수 없습니다(저장소 장애).'); }

// 원표 닫기와 문서 마감(멱등). C 줄(수업 단계 전환)이 다음 단계로 넘어가기 전에 부른다
async function closePoll(fb, redis, lid, pid, now = Date.now) {
    U.check(U.LID_RE.test(lid) && PID_RE.test(pid), 404, 'not_found', '문항이 없습니다.');
    try { await redis.eval(LUA_CLOSE, [voteKey(lid, pid)], [String(KEEP_SEC)]); } catch { serverFail(); }
    const t = now();
    let changed = false;
    await fb.runTransaction(async tx => {
        const p = await tx.get(pollPath(lid, pid));
        if (!p) return;
        if (p.status === 'open') { tx.update(pollPath(lid, pid), { status: 'closed', closedAt: t }); changed = true; }
    });
    return { ok: true, changed };
}

// 문항 문서 만들기(바로 출제와 준비한 질문 출제가 같이 쓴다). 원표를 먼저 열고 문서를 쓴다
async function createPoll(fb, redis, lid, src, now, extra = {}) {
    let cnt;
    try { cnt = Number(await redis.eval(LUA_COUNT, [countKey(lid)], [String(KEEP_SEC)])); } catch { serverFail(); }
    U.check(cnt <= LIMIT.perLesson, 409, 'poll_limit', `한 수업에 문항은 ${LIMIT.perLesson}개까지예요.`);
    const t = now(), pid = U.newId('p');
    const doc = { kind: src.kind, question: src.question, status: 'open', shown: false, createdAt: t, ...(src.options ? { options: src.options } : {}), ...extra };
    try { await redis.eval(LUA_OPEN, [voteKey(lid, pid)], [String(KEEP_SEC), src.kind, String(src.options ? src.options.length : 0)]); } catch { serverFail(); }
    await fb.set(pollPath(lid, pid), doc);
    return { pid, poll: doc };
}

// 질문 내용 검사(만들기와 준비가 같이 쓴다)
function cleanQuestion(b) {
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
    return { kind, question, ...(options ? { options } : {}) };
}

// 준비한 질문을 낸다(멱등). 이미 낸 질문이면 다시 열지 않고 그 pid 를 돌려준다(뒤로 가도 자동 재출제 없음, D-T03-5).
// C 줄(수업 단계 전환)이 그 차례가 되면 부른다. 반환 { pid, poll, existing }
async function publishDraft(fb, redis, lid, qid, now = Date.now) {
    U.check(U.LID_RE.test(lid) && QID_RE.test(qid), 404, 'not_found', '준비한 질문이 없습니다.');
    // 같은 질문을 두 요청이 동시에 내지 않게 먼저 '내는 중' 자리를 잡는다
    let draft, claimed = false;
    await fb.runTransaction(async tx => {
        const d = await tx.get(draftPath(lid, qid));
        draft = d;
        if (!d || d.pid || (d.publishing && !stuck(d, now()))) return;
        tx.update(draftPath(lid, qid), { publishing: now() });
        claimed = true;
    });
    U.check(draft, 404, 'not_found', '준비한 질문이 없습니다.');
    if (draft.pid) {
        const p = await fb.get(pollPath(lid, draft.pid));
        return { pid: draft.pid, poll: p, existing: true };
    }
    U.check(claimed, 409, 'publishing', '이 질문을 내는 중이에요. 잠시 뒤 다시 하세요.');
    let made;
    try { made = await createPoll(fb, redis, lid, draft, now, { qid }); }
    catch (e) { await fb.update(draftPath(lid, qid), { publishing: null }).catch(() => {}); throw e; }
    await fb.update(draftPath(lid, qid), { pid: made.pid, publishing: null, publishedAt: now() });
    return { ...made, existing: false };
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
    router.param('qid', (req, res, next, qid) => QID_RE.test(qid) ? next() : res.status(404).json({ error: 'not_found', message: '준비한 질문이 없습니다.' }));

    // 교사: 이 수업의 반 주인이고 지금 판 동의를 했는지
    async function ownLesson(req) {
        const lesson = await fb.get(lessonPath(req.params.lid));
        U.check(lesson, 404, 'not_found', '수업이 없습니다.');
        const room = await fb.get(`class_rooms/${lesson.rid}`);
        U.check(room && room.owner === req.teacher.uid, 403, 'not_owner', '이 반의 선생님만 할 수 있습니다.');
        await assertConsent(fb, req.teacher.uid);
        return lesson;
    }
    // 지금 번호 주인: sid → 번호(번호를 넘긴 옛 주인은 들어가지 않는다)
    async function seatOf(rid) {
        const acc = await fb.get(`class_rooms/${rid}/access/now`);
        return new Map(Object.entries(acc?.seats || {}).map(([no, s]) => [s.sid, Number(no)]));
    }
    // 원표를 닫는다. 수명이 다해 키가 없어졌어도 HSET 이 수명 없는 새 키를 만들므로 수명을 다시 건다
    async function closeVotes(lid, pid) {
        try { await redis.eval(LUA_CLOSE, [voteKey(lid, pid)], [String(KEEP_SEC)]); } catch { serverFail(); }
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
        const q = cleanQuestion(b);
        const made = await createPoll(fb, redis, lid, q, now);
        res.status(201).json(made);
    }));

    // 교사: 준비한 질문 만들기, 고치기, 지우기. body {op:'create'|'update'|'delete', qid?, kind, question, options?}
    // 준비한 질문은 drafts(교사만 읽음)에만 있고 학생이 읽을 수 있는 곳에는 내기 전까지 아무것도 없다
    router.post('/lessons/:lid/drafts', auth.teacher(), wrap(async (req, res) => {
        const lid = req.params.lid, b = req.body || {};
        await ownLesson(req);
        await rate(req.teacher.uid, 'pollnew', RATE.createPerMin, 60);
        const op = b.op || 'create';
        if (op === 'create') {
            const q = cleanQuestion(b);
            const listed = await fb.list(`class_lessons/${lid}/drafts`, { pageSize: LIMIT.drafts + 1 });
            U.check((listed.docs || []).length < LIMIT.drafts, 409, 'draft_limit', `준비한 질문은 한 수업에 ${LIMIT.drafts}개까지예요.`);
            const qid = U.newId('q'), t = now();
            const doc = { ...q, createdAt: t, updatedAt: t };
            await fb.set(draftPath(lid, qid), doc);
            return res.status(201).json({ qid, draft: doc });
        }
        const qid = String(b.qid || '');
        U.check(QID_RE.test(qid), 404, 'not_found', '준비한 질문이 없습니다.');
        const cur = await fb.get(draftPath(lid, qid));
        U.check(cur, 404, 'not_found', '준비한 질문이 없습니다.');
        U.check(!cur.pid && (!cur.publishing || stuck(cur, now())), 409, 'already_published', '이미 낸 질문은 고치거나 지울 수 없어요.');
        if (op === 'update') {
            const q = cleanQuestion({ ...cur, ...b });
            const doc = { ...q, createdAt: cur.createdAt, updatedAt: now() };
            await fb.set(draftPath(lid, qid), doc);
            return res.json({ qid, draft: doc });
        }
        if (op === 'delete') { await fb.delete(draftPath(lid, qid)); return res.json({ ok: true, qid }); }
        U.fail(400, 'bad_op', '알 수 없는 일이에요.');
    }));

    // 교사: 준비한 질문 목록(교사 화면용)
    router.get('/lessons/:lid/drafts', auth.teacher(), wrap(async (req, res) => {
        await ownLesson(req);
        const listed = await fb.list(`class_lessons/${req.params.lid}/drafts`, { pageSize: LIMIT.drafts });
        res.json({ drafts: (listed.docs || []).map(d => ({ qid: d.id, ...d.data })) });
    }));

    // 교사: 준비한 질문을 지금 바로 내기(수업 순서와 상관없이). 단계 전환에서는 C 줄이 publishDraft 를 직접 부른다
    router.post('/lessons/:lid/drafts/:qid/publish', auth.teacher(), wrap(async (req, res) => {
        const lid = req.params.lid;
        const lesson = await ownLesson(req);
        await rate(req.teacher.uid, 'pollnew', RATE.createPerMin, 60);
        await guard(fb, lid, lesson.rid, now());
        const out = await publishDraft(fb, redis, lid, req.params.qid, now);
        res.status(out.existing ? 200 : 201).json(out);
    }));

    // 학생: 답하기. body {choice} 또는 {text}. 첫 답만, 응답에는 접수 여부만(집계 없음)
    router.post('/lessons/:lid/polls/:pid/answer', auth.student(), wrap(async (req, res) => {
        const s = req.student, { lid, pid } = req.params, b = req.body || {};
        await rate(`${s.rid}:${s.no}`, 'pollans', RATE.answerPerMin, 60);
        await guard(fb, lid, s.rid, now());
        const poll = await loadPoll(lid, pid);
        U.check(poll.status === 'open', 409, 'poll_closed', '이미 마감된 문항이에요.');
        let val, isChoice;
        if (b.unsure === true) {
            val = UNSURE_VALUE; isChoice = '';
        } else if (poll.kind === 'short') {
            val = U.str(b.text, LIMIT.short);
            U.check(val, 400, 'bad_answer', '답을 적어 주세요.');
            isChoice = '';
        } else {
            const n = (poll.options || OX).length;
            U.check(Number.isInteger(b.choice) && b.choice >= 0 && b.choice < n, 400, 'bad_answer', '보기를 골라 주세요.');
            val = String(b.choice); isChoice = val;
        }
        let r;
        try { r = Number(await redis.eval(LUA_VOTE, [voteKey(lid, pid)], [s.sid, VAL_PREFIX + val, isChoice])); }
        catch { U.fail(503, 'redis_down', '잠시 쓸 수 없습니다(저장소 장애).'); }
        U.check(r !== -1, 409, 'poll_closed', '이미 마감된 문항이에요.');
        U.check(r !== -2, 409, 'already_answered', '이미 답했어요. 첫 답만 셉니다.');
        res.json({ ok: true, accepted: true });
    }));

    // 학생: 내 답(새로 고침 뒤 화면 되살리기). 다른 학생 답과 집계는 주지 않는다
    router.get('/lessons/:lid/polls/:pid/mine', auth.student(), wrap(async (req, res) => {
        const s = req.student, { lid, pid } = req.params;
        await rate(`${s.rid}:${s.no}`, 'pollmine', RATE.answerPerMin, 60);
        // 닫힌 수업(손으로 닫기, 3시간 자동 닫기)과 다른 반 수업은 조회도 막는다(T02 D-T02-3, 설계서 5-3)
        await guard(fb, lid, s.rid, now());
        const poll = await loadPoll(lid, pid);
        const v = unval(await redis.hget(voteKey(lid, pid), `v:${s.sid}`));
        const answered = v !== null;
        const out = { answered };
        if (answered && v === UNSURE_VALUE) out.unsure = true;
        else if (answered) out[poll.kind === 'short' ? 'text' : 'choice'] = poll.kind === 'short' ? v : Number(v);
        res.json(out);
    }));

    // 교사: 지금까지의 집계(공개 전에도 교사 화면에서만 본다 — Firestore 에 쓰지 않으므로 학생은 못 읽는다)
    router.get('/lessons/:lid/polls/:pid/tally', auth.teacher(), wrap(async (req, res) => {
        const { lid, pid } = req.params;
        const lesson = await ownLesson(req);
        await rate(req.teacher.uid, 'polltally', RATE.tallyPerMin, 60);   // 화면은 3초마다(분당 20). 탭을 여럿 열어도 넘지 않게(감사 F-3)
        const poll = await loadPoll(lid, pid);
        const h = await redis.hgetall(voteKey(lid, pid)), who = await seatOf(lesson.rid);
        // nos: 답을 낸 번호(선생님 좌석표 표시용). 무엇을 냈는지는 /activity 에서만 준다
        const nos = Object.keys(h || {}).filter(f => f.startsWith('v:')).map(f => who.get(f.slice(2))).filter(Boolean).sort((a, b) => a - b);
        res.json({ ...tally(h, poll), nos });
    }));

    // 교사: 지난 수업 요약용 합계만 돌려준다. 학생 번호, 별명, 개별 답은 응답에 넣지 않는다.
    router.get('/lessons/:lid/activity-summary', auth.teacher(), wrap(async (req, res) => {
        const { lid } = req.params;
        const lesson = await ownLesson(req);
        await rate(req.teacher.uid, 'activity', RATE.activityPerMin, 60);
        const listed = await fb.list(`class_lessons/${lid}/polls`, { pageSize: LIMIT.perLesson });
        const polls = (listed.docs || []).map(d => ({ pid: d.id, ...d.data }))
            .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
        const votes = await Promise.all(polls.map(p => redis.hgetall(voteKey(lid, p.pid))));
        const details = polls.map((p, i) => ({
            question: p.question,
            responses: Object.keys(votes[i] || {}).filter(field => field.startsWith('v:')).length
        }));
        const strokeRows = Object.entries((await redis.hgetall(K.strokes(lid, 'person'))) || {});
        const studentsDrew = new Set(strokeRows.flatMap(([field, value]) => {
            const match = /\|n(\d+)(?:\.[0-9a-f]+)?$/.exec(field);
            return match && Number(value) > 0 ? [match[1]] : [];
        })).size;
        res.json({
            questionCount: details.length,
            totalResponses: details.reduce((sum, poll) => sum + poll.responses, 0),
            studentsDrew,
            polls: details
        });
    }));

    // 교사: 활동 결과. 이 수업의 질문마다 학생 번호별 답과, 학생마다 그린 선 수. 선생님 화면에만 쓰고 Firestore 에 남기지 않는다
    router.get('/lessons/:lid/activity', auth.teacher(), wrap(async (req, res) => {
        const { lid } = req.params;
        const lesson = await ownLesson(req);
        await rate(req.teacher.uid, 'activity', RATE.activityPerMin, 60);
        const [listed, who] = await Promise.all([fb.list(`class_lessons/${lid}/polls`, { pageSize: LIMIT.perLesson }), seatOf(lesson.rid)]);
        const polls = (listed.docs || []).map(d => ({ pid: d.id, ...d.data })).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
        const votes = await Promise.all(polls.map(p => redis.hgetall(voteKey(lid, p.pid))));
        const out = polls.map((p, i) => {
            const answers = {};
            for (const [f, v] of Object.entries(votes[i] || {})) {
                const no = f.startsWith('v:') && who.get(f.slice(2));
                if (no) {
                    const value = unval(v);
                    answers[no] = value === UNSURE_VALUE ? { unsure: true } : p.kind === 'short' ? value : Number(value);
                }
            }
            return { pid: p.pid, kind: p.kind, question: p.question, options: p.options || null, status: p.status, answers };
        });
        // 판서 장부(lib/strokes.js): 함께 쪽은 'shared/p1#0|n3', 각자 쪽은 '<sid>/p1#0|n3'
        const strokes = {};
        for (const [f, v] of Object.entries((await redis.hgetall(K.strokes(lid, 'person'))) || {})) {
            // 장부 이름 끝 'n<번호>.<sid 해시>'. 지금 그 번호 주인의 것만 센다(번호를 넘기면 옛 주인 선 수가 붙지 않게, 감사 E L2)
            const m = /\|n(\d+)(?:\.([0-9a-f]+))?$/.exec(f);
            if (!m || !(Number(v) > 0)) continue;
            const sid = [...who].find(([, no]) => no === Number(m[1]))?.[0];
            if (m[2] && (!sid || U.sha256('stroke:' + sid).slice(0, 12) !== m[2])) continue;
            strokes[m[1]] = (strokes[m[1]] || 0) + Number(v);
        }
        res.json({ polls: out, strokes, at: now() });
    }));

    // 교사: 마감(더 받지 않음, 공개는 따로)
    router.post('/lessons/:lid/polls/:pid/close', auth.teacher(), wrap(async (req, res) => {
        const { lid, pid } = req.params;
        await ownLesson(req);
        await loadPoll(lid, pid);
        await closePoll(fb, redis, lid, pid, now);
        res.json({ ok: true });
    }));

    // 교사: 결과 공개(마감도 함께). 이때 처음으로 집계를 문항 문서에 적는다.
    // 짧은 답은 body.picks(교사가 고른 답 글)만 공개한다. 고르지 않으면 답한 수만 공개한다(D-T03-5)
    router.post('/lessons/:lid/polls/:pid/reveal', auth.teacher(), wrap(async (req, res) => {
        const { lid, pid } = req.params;
        await ownLesson(req);
        const poll = await loadPoll(lid, pid);
        await closeVotes(lid, pid);
        const result = publicResult(tally(await redis.hgetall(voteKey(lid, pid)), poll), poll, (req.body || {}).picks);
        const t = now();
        await fb.update(pollPath(lid, pid), { status: 'closed', shown: true, result, closedAt: poll.closedAt || t, shownAt: t });
        res.json({ ok: true, result });
    }));

    return router;
}

module.exports = { CLAIM_MS, createRouter, tally, publicResult, publishDraft, closePoll, createPoll, cleanQuestion, unval,
    LIMIT, KINDS, PID_RE, QID_RE, voteKey, draftPath, countKey, LUA_VOTE, LUA_OPEN, LUA_CLOSE, VAL_PREFIX, UNSURE_VALUE };
