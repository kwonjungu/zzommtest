'use strict';
// 퀴즈 서버(설계서 7-6 확정본, 어드바이저 Q01~Q03). 문항 생성(Solar)은 lib/quiz-gen.js, 이 파일은 원본, 배포 회차, 채점, 실시간 진행.
//
// 정답 지키기(7-6 3항, D-Q02-2)
//   원본 class_rooms/{rid}/quizzes/{qid}           교사만 읽음(정답, 해설, 근거 포함)
//   회차 class_rooms/{rid}/quizzes/{qid}/runs/{runId} 학생이 읽음: 문제와 보기만. 마감 뒤에만 reveal(정답, 해설)
//   학생 결과 runs/{runId}/students/{sid}            교사, 본인. 마감 전에는 정오와 점수만
//   실시간 class_lessons/{lid}/quiz/live            지금 문제와 보기, 시작과 마감 시각. 문항 마감 뒤에만 정답과 순위(별명과 점수만)
//   정답 키 Redis class:quiz:{rid}:{qid}:{runId}:key 배포 때 고정. 원본을 고쳐도 진행 중 회차 채점은 그대로
//   원표 Redis class:quiz:{rid}:{qid}:{runId}:q{idx} 해시. '#start' '#end' '#agg' 와 's:<sid>' = "<요청식별자>|<받은시각>|<번호>|<답>"
//
// 공정성(7-6 4항, D-Q02-3, D-Q03-2): 첫 답만 인정, 같은 요청 식별자로 같은 답을 다시 보내면 처음 결과, 다른 답이면 409.
//   마감은 원표 해시의 '#end' 를 Lua 가 서버 시각으로 본다. 교사가 문항을 넘기면 '#end' 를 그 순간으로 당겨 늦은 답을 막는다.
//   실시간은 마감 전 응답에 정오를 담지 않는다(접수만). 각자 풀기는 마감 전 정오만, 정답과 해설은 회차 마감 뒤.
const express = require('express');
const U = require('./shared/util');
const { K, incrEx } = require('./shared/redis');

const LIMIT = { items: 30, q: 300, choice: 100, choices: 6, explain: 300, evidence: 300, short: 30, title: 60 };
const RATE = { answerPerSec: 5, teacherPerSec: 10 };
const LIVE_SEC = { def: 20, min: 5, max: 120 };
const POINTS = { base: 1000, fast: 300, mid: 150 };   // 구간 가점: 처음 3분의 1, 다음 3분의 1, 마지막
const KEEP_SEC = 40 * 86400;
const REQ_RE = /^[A-Za-z0-9_-]{6,40}$/;
const RUN_TYPES = new Set(['mc', 'ox', 'short']);

const quizPath = (rid, qid) => `class_rooms/${rid}/quizzes/${qid}`;
const runPath = (rid, qid, runId) => `${quizPath(rid, qid)}/runs/${runId}`;
const resultPath = (rid, qid, runId, sid) => `${runPath(rid, qid, runId)}/students/${sid}`;
const livePath = lid => `class_lessons/${lid}/quiz/live`;
const keyKey = (rid, qid, runId) => `class:quiz:${rid}:${qid}:${runId}:key`;
const ballotKey = (rid, qid, runId, idx) => `class:quiz:${rid}:${qid}:${runId}:q${idx}`;

const LUA = {
    // 답 하나 받기. KEYS[1]=원표 해시. ARGV: 필드('s:'+sid), 요청식별자, 저장값, 지금(ms), 답
    // 2 = 같은 요청 식별자로 같은 답을 다시 보냄(처음 결과), 1 = 받음, -1 = 마감 지남, -2 = 이미 다른 답, -3 = 원표 없음(유실)
    // 재전송 판정을 마감 판정보다 먼저 해서, 마감 전에 받은 답의 재전송은 마감 뒤에도 처음 결과를 돌려준다(Q2-16)
    answer: `-- cq:answer
local cur = redis.call('HGET', KEYS[1], ARGV[1])
if cur then
  local r, a = string.match(cur, '^([^|]*)|[^|]*|[^|]*|(.*)$')
  if r == ARGV[2] and a == ARGV[5] then return 2 end
  return -2
end
local e = redis.call('HGET', KEYS[1], '#end')
if not e then return -3 end
if tonumber(ARGV[4]) >= tonumber(e) then return -1 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[3])
return 1`,
    // 문항 마감을 지금으로 당기기(이미 지났으면 그대로). 원표가 없으면 -3
    closeNow: `-- cq:close_now
local e = redis.call('HGET', KEYS[1], '#end')
if not e then return -3 end
if tonumber(ARGV[1]) < tonumber(e) then redis.call('HSET', KEYS[1], '#end', ARGV[1]) end
return 1`
};

// 원표 저장값 읽기: "<요청식별자>|<받은시각>|<번호>|<답>"
function parseVal(v) {
    const s = String(v || '');
    const a = s.indexOf('|'), b = s.indexOf('|', a + 1), c = s.indexOf('|', b + 1);
    if (a < 0 || b < 0 || c < 0) return null;
    return { reqId: s.slice(0, a), at: Number(s.slice(a + 1, b)), no: Number(s.slice(b + 1, c)), ans: s.slice(c + 1) };
}

// ---- 문항 검사 ----
function cleanItem(it, i) {
    U.check(it && typeof it === 'object', 400, 'bad_item', `${i + 1}번 문항 모양이 올바르지 않습니다.`);
    const type = String(it.type || '');
    U.check(['mc', 'ox', 'short', 'pair'].includes(type), 400, 'bad_item', `${i + 1}번 문항 종류가 올바르지 않습니다.`);
    const q = U.str(it.q, LIMIT.q);
    U.check(q, 400, 'bad_item', `${i + 1}번 문제가 비었습니다.`);
    const out = { type, q, explain: U.str(it.explain, LIMIT.explain), evidence: U.str(it.evidence, LIMIT.evidence), checked: it.checked === true };
    if (type === 'mc') {
        const ch = Array.isArray(it.choices) ? it.choices.map(c => U.str(c, LIMIT.choice)).filter(Boolean) : [];
        U.check(ch.length >= 2 && ch.length <= LIMIT.choices, 400, 'bad_item', `${i + 1}번 보기는 2개에서 ${LIMIT.choices}개까지입니다.`);
        const a = Number(it.answer);
        U.check(Number.isInteger(a) && a >= 0 && a < ch.length, 400, 'bad_item', `${i + 1}번 정답 보기가 올바르지 않습니다.`);
        Object.assign(out, { choices: ch, answer: a });
    } else if (type === 'ox') {
        U.check(it.answer === 'O' || it.answer === 'X', 400, 'bad_item', `${i + 1}번 정답은 O 또는 X 입니다.`);
        out.answer = it.answer;
    } else if (type === 'short') {
        const alts = (Array.isArray(it.answer) ? it.answer : [it.answer]).map(a => U.str(a, LIMIT.short)).filter(Boolean).slice(0, 5);
        U.check(alts.length, 400, 'bad_item', `${i + 1}번 정답이 비었습니다.`);
        out.answer = alts;
    } else {
        out.answer = U.str(it.answer, LIMIT.choice);   // 낱말과 뜻 짝: q 가 낱말, answer 가 뜻(낱말 카드용, 회차로 내지 않음)
        U.check(out.answer, 400, 'bad_item', `${i + 1}번 뜻이 비었습니다.`);
    }
    return out;
}
const norm = s => String(s || '').toLowerCase().replace(/\s+/g, '');
function grade(item, ans) {
    if (item.type === 'mc') return Number(ans) === item.answer;
    if (item.type === 'ox') return ans === item.answer;
    if (item.type === 'short') return item.answer.some(a => norm(a) === norm(ans));
    return false;
}
function cleanAnswer(item, a) {
    if (item.type === 'mc') { const n = Number(a); U.check(Number.isInteger(n) && n >= 0 && n < item.n, 400, 'bad_answer', '보기를 골라 주세요.'); return String(n); }
    if (item.type === 'ox') { U.check(a === 'O' || a === 'X', 400, 'bad_answer', 'O 또는 X 를 골라 주세요.'); return a; }
    const s = U.str(a, LIMIT.short); U.check(s, 400, 'bad_answer', '답을 적어 주세요.'); return s;
}
const publicItem = it => ({ type: it.type, q: it.q, ...(it.type === 'mc' ? { choices: it.choices } : {}) });
function points(at, start, end) {
    const dur = Math.max(1, end - start), f = (at - start) / dur;
    return POINTS.base + (f < 1 / 3 ? POINTS.fast : f < 2 / 3 ? POINTS.mid : 0);
}

function createRouter({ fb, redis, auth, lessonGuard, now = Date.now }) {
    const router = express.Router();
    router.use(express.json({ limit: '256kb' }));
    const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
    const guard = lessonGuard || require('./lessons').assertLessonWritable;
    const teacher = [auth.teacher(), auth.ownRoom()];
    async function rate(id, bucket, max) {
        let n;
        try { n = await incrEx(redis, K.rl(id, bucket, Math.floor(now() / 1000)), 2); }
        catch { U.fail(503, 'redis_down', '잠시 뒤에 다시 하세요.'); }
        U.check(n <= max, 429, 'rate_limited', '너무 빨리 보냈어요. 잠깐 기다려 주세요.', { retryAfter: 1 });
    }
    const idOk = (re, v, what) => U.check(re.test(String(v)), 404, 'not_found', `${what}가 없습니다.`);
    router.param('rid', (req, res, next, v) => { try { idOk(U.RID_RE, v, '반'); next(); } catch (e) { next(e); } });
    router.param('qid', (req, res, next, v) => { try { idOk(U.ID_RE, v, '퀴즈'); next(); } catch (e) { next(e); } });
    router.param('runId', (req, res, next, v) => { try { idOk(U.ID_RE, v, '회차'); next(); } catch (e) { next(e); } });

    async function loadKey(rid, qid, runId) {
        const k = U.parseJson(await redis.get(keyKey(rid, qid, runId)));
        U.check(k && Array.isArray(k.items), 503, 'quiz_key_lost', '채점 정보를 잃어 이 회차를 멈췄어요. 선생님이 다시 내 주세요.');
        return k;
    }
    async function haltRun(rid, qid, runId) {
        try { await fb.update(runPath(rid, qid, runId), { status: 'halted', haltedAt: now() }); } catch { /* 이미 없을 수 있음 */ }
    }

    // ===== 교사: 원본 =====
    router.post('/rooms/:rid/quizzes', ...teacher, wrap(async (req, res) => {
        await rate(req.teacher.uid, 'quizT', RATE.teacherPerSec);
        const b = req.body || {};
        const items = Array.isArray(b.items) ? b.items : [];
        U.check(items.length >= 1 && items.length <= LIMIT.items, 400, 'bad_items', `문항은 1개에서 ${LIMIT.items}개까지입니다.`);
        const qid = U.newId('q'), t = now();
        const doc = { title: U.str(b.title, LIMIT.title) || '퀴즈', items: items.map(cleanItem), source: U.str(b.source, 200), createdAt: t, updatedAt: t };
        await fb.set(quizPath(req.params.rid, qid), doc);
        res.status(201).json({ qid, quiz: doc });
    }));
    // 문항 고치기(교사 확인 표시 checked 포함). 진행 중 회차의 정답 키는 바뀌지 않는다(D-Q02-2)
    router.put('/rooms/:rid/quizzes/:qid', ...teacher, wrap(async (req, res) => {
        await rate(req.teacher.uid, 'quizT', RATE.teacherPerSec);
        const cur = await fb.get(quizPath(req.params.rid, req.params.qid));
        U.check(cur, 404, 'not_found', '퀴즈가 없습니다.');
        const b = req.body || {};
        const items = Array.isArray(b.items) ? b.items : cur.items;
        U.check(items.length >= 1 && items.length <= LIMIT.items, 400, 'bad_items', `문항은 1개에서 ${LIMIT.items}개까지입니다.`);
        const patch = { items: items.map(cleanItem), updatedAt: now(), ...(b.title !== undefined ? { title: U.str(b.title, LIMIT.title) || '퀴즈' } : {}) };
        await fb.update(quizPath(req.params.rid, req.params.qid), patch);
        res.json({ ok: true });
    }));

    // ===== 교사: 배포(회차 만들기) =====
    // body {mode:'self', closeAt} 또는 {mode:'live', lid, seconds}
    router.post('/rooms/:rid/quizzes/:qid/runs', ...teacher, wrap(async (req, res) => {
        await rate(req.teacher.uid, 'quizT', RATE.teacherPerSec);
        const { rid, qid } = req.params, b = req.body || {}, t = now();
        const quiz = await fb.get(quizPath(rid, qid));
        U.check(quiz, 404, 'not_found', '퀴즈가 없습니다.');
        const items = quiz.items || [];
        U.check(items.every(it => RUN_TYPES.has(it.type)), 409, 'pair_not_runnable', '낱말 짝 문항은 낱말 카드로만 씁니다. 회차로 낼 수 없어요.');
        U.check(items.every(it => it.checked === true), 409, 'unchecked_items', '선생님이 확인하지 않은 문항이 있어요. 모두 확인한 뒤 내 주세요.');
        const mode = b.mode === 'live' ? 'live' : 'self';
        const runId = U.newId('n');
        const run = { qid, mode, status: 'open', title: quiz.title, count: items.length, items: items.map(publicItem), createdAt: t };
        if (mode === 'self') {
            const closeAt = Number(b.closeAt);
            U.check(Number.isFinite(closeAt) && closeAt > t && closeAt <= t + 30 * 86400000, 400, 'bad_close', '마감은 지금부터 30일 안으로 정해 주세요.');
            run.closeAt = closeAt;
        } else {
            U.check(U.LID_RE.test(String(b.lid)), 400, 'bad_lesson', '진행 중인 수업에서 실시간 퀴즈를 열어 주세요.');
            await guard(fb, b.lid, rid, t);
            const sec = Number(b.seconds) || LIVE_SEC.def;
            run.lid = b.lid; run.seconds = U.clamp(Math.round(sec), LIVE_SEC.min, LIVE_SEC.max); run.idx = -1;
        }
        // 정답 키를 회차에 고정(원본을 나중에 고쳐도 이 회차 채점은 그대로)
        const key = { items: items.map(it => ({ type: it.type, answer: it.answer, explain: it.explain, n: it.type === 'mc' ? it.choices.length : 0 })) };
        const answerKey = keyKey(rid, qid, runId);
        const ballotKeys = items.map((_, i) => ballotKey(rid, qid, runId, i));
        // Redis 키를 만들기 전에 반 키 목록에 전체 이름을 기록한다. 등록 실패 시 미추적 키는 만들지 않는다.
        await redis.hset(K.roomKeys(rid), Object.fromEntries([answerKey, ...ballotKeys].map(name => [name, 1])));
        await redis.set(answerKey, JSON.stringify(key), { ex: KEEP_SEC });
        if (mode === 'self') {
            // 각자 풀기: 문항마다 원표 해시를 미리 만들고 '#end' 에 회차 마감
            for (let i = 0; i < items.length; i++) {
                const bk = ballotKeys[i];
                await redis.hset(bk, { '#start': String(t), '#end': String(run.closeAt) });
                await redis.expire(bk, KEEP_SEC);
            }
        }
        await fb.set(runPath(rid, qid, runId), run);
        res.status(201).json({ runId, run });
    }));

    // ===== 실시간: 문항 마감 집계 =====
    async function finalizeLive(rid, qid, runId, run, idx) {
        const bk = ballotKey(rid, qid, runId, idx);
        const r = Number(await redis.eval(LUA.closeNow, [bk], [String(now())]));
        const lp = livePath(run.lid);
        if (r === -3) {   // 원표 유실: 그 문항만 무효(Q-T21)
            await fb.update(lp, { done: true, voided: true, answer: null, ranking: [] }).catch(() => {});
            return { voided: true };
        }
        const h = (await redis.hgetall(bk)) || {};
        if (String(h['#agg']) === '1') return { already: true };   // Upstash 는 숫자처럼 보이는 값을 숫자로 돌려줄 수 있어 String 으로 견준다
        const key = await loadKey(rid, qid, runId);
        const item = key.items[idx];
        const start = Number(h['#start']), end = Number(h['#dur']) ? start + Number(h['#dur']) : Number(h['#end']);
        const got = [];
        for (const [f, v] of Object.entries(h)) {
            if (!f.startsWith('s:')) continue;
            const p = parseVal(v); if (!p) continue;
            const ok = grade(item, item.type === 'mc' ? Number(p.ans) : p.ans);
            got.push({ sid: f.slice(2), no: p.no, ok, pts: ok ? points(p.at, start, end) : 0 });
        }
        // 학생 결과 문서에 이 문항 점수 더하기(본인만 읽음). 30명이라 하나씩 읽고 쓴다
        const voided = new Set(run.voided || []);
        const totals = [];
        for (const g of got) {
            const rp = resultPath(rid, qid, runId, g.sid);
            const cur = (await fb.get(rp)) || { live: {}, no: g.no };
            const live = { ...(cur.live || {}), [idx]: { ok: g.ok, pts: g.pts } };
            const score = Object.entries(live).reduce((s, [k, v]) => s + (voided.has(Number(k)) ? 0 : Number(v.pts) || 0), 0);
            await fb.set(rp, { no: g.no, live, score, updatedAt: now() });
            totals.push({ no: g.no, score });
        }
        const ranking = await rankingOf(rid, totals);
        await fb.update(lp, { done: true, answer: item.answer, explain: item.explain || '', ranking, counts: { answered: got.length, correct: got.filter(g => g.ok).length } });
        await redis.hset(bk, { '#agg': '1' });   // Firestore 반영이 끝난 뒤에만 표시(실패하면 다시 집계, Q-T23)
        return { answered: got.length };
    }
    // 순위표: 별명과 점수만(sid, 번호는 넣지 않음, Q-T10). 위 10명
    async function rankingOf(rid, totals) {
        const top = totals.sort((a, b) => b.score - a.score).slice(0, 10);
        const out = [];
        for (const t of top) {
            const seat = await fb.get(`class_rooms/${rid}/seats/${t.no}`);
            out.push({ nick: (seat && seat.nick) || '친구', score: t.score });
        }
        return out;
    }

    // 다음 문항(앞 문항이 진행 중이면 마감 집계 뒤 시작). 마지막 다음이면 회차를 끝낸다
    router.post('/rooms/:rid/quizzes/:qid/runs/:runId/next', ...teacher, wrap(async (req, res) => {
        await rate(req.teacher.uid, 'quizT', RATE.teacherPerSec);
        const { rid, qid, runId } = req.params, t = now();
        const run = await fb.get(runPath(rid, qid, runId));
        U.check(run && run.mode === 'live', 404, 'not_found', '실시간 회차가 없습니다.');
        U.check(run.status === 'open', 409, 'run_closed', '끝난 회차입니다.');
        await guard(fb, run.lid, rid, t);
        await loadKey(rid, qid, runId).catch(async e => { await haltRun(rid, qid, runId); throw e; });
        if (run.idx >= 0) await finalizeLive(rid, qid, runId, run, run.idx);
        const idx = run.idx + 1;
        if (idx >= run.count) {
            await fb.update(runPath(rid, qid, runId), { status: 'closed', closedAt: t });
            await fb.update(livePath(run.lid), { finished: true });
            return res.json({ finished: true });
        }
        const bk = ballotKey(rid, qid, runId, idx), endAt = t + run.seconds * 1000;
        await redis.hset(bk, { '#start': String(t), '#end': String(endAt), '#dur': String(run.seconds * 1000) });
        await redis.expire(bk, KEEP_SEC);
        await fb.update(runPath(rid, qid, runId), { idx });
        // 실시간 문서에는 지금 문제와 보기만(정답은 마감 뒤에 finalizeLive 가 적음, Q-T03)
        await fb.set(livePath(run.lid), { runId, qid, idx, total: run.count, item: run.items[idx], startAt: t, endAt, done: false });
        res.json({ idx, endAt });
    }));
    // 지금 문항을 마감 시각 전에 닫고 정답과 순위 공개
    router.post('/rooms/:rid/quizzes/:qid/runs/:runId/reveal', ...teacher, wrap(async (req, res) => {
        await rate(req.teacher.uid, 'quizT', RATE.teacherPerSec);
        const { rid, qid, runId } = req.params;
        const run = await fb.get(runPath(rid, qid, runId));
        U.check(run, 404, 'not_found', '회차가 없습니다.');
        if (run.mode === 'live') {
            U.check(run.idx >= 0, 409, 'not_started', '아직 문항을 시작하지 않았어요.');
            return res.json(await finalizeLive(rid, qid, runId, run, run.idx));
        }
        res.json(await finishSelf(rid, qid, runId, run, true));
    }));
    // 배포 뒤 틀린 문항을 무효로(점수에서 빼고 순위 다시 셈, Q-T28)
    router.post('/rooms/:rid/quizzes/:qid/runs/:runId/void', ...teacher, wrap(async (req, res) => {
        const { rid, qid, runId } = req.params, idx = Number((req.body || {}).idx);
        const run = await fb.get(runPath(rid, qid, runId));
        U.check(run, 404, 'not_found', '회차가 없습니다.');
        U.check(Number.isInteger(idx) && idx >= 0 && idx < run.count, 400, 'bad_idx', '문항 번호가 올바르지 않습니다.');
        const voided = [...new Set([...(run.voided || []), idx])];
        await fb.update(runPath(rid, qid, runId), { voided });
        const docs = await fb.list(`${runPath(rid, qid, runId)}/students`, { pageSize: 300 });
        const totals = [];
        for (const d of docs.docs) {
            const part = run.mode === 'live' ? d.data.live || {} : d.data.answers || {};
            const score = Object.entries(part).reduce((s, [k, v]) => s + (voided.includes(Number(k)) ? 0 : run.mode === 'live' ? Number(v.pts) || 0 : v.ok ? 1 : 0), 0);
            await fb.update(`${runPath(rid, qid, runId)}/students/${d.id}`, { score });
            totals.push({ no: d.data.no, score });
        }
        if (run.mode === 'live') await fb.update(livePath(run.lid), { ranking: await rankingOf(rid, totals), voidedIdx: voided }).catch(() => {});
        res.json({ voided });
    }));

    // ===== 각자 풀기 마감: 정답과 해설 공개(D-Q02-1) =====
    async function finishSelf(rid, qid, runId, run, byTeacher) {
        if (run.status !== 'open' && run.reveal) return { closed: true };
        U.check(byTeacher || now() >= Number(run.closeAt), 409, 'run_open', '아직 마감 전이에요.');
        const key = await loadKey(rid, qid, runId).catch(async e => { await haltRun(rid, qid, runId); throw e; });
        const t = now();
        if (byTeacher && t < Number(run.closeAt)) {   // 일찍 마감: 남은 원표 마감도 당긴다
            for (let i = 0; i < run.count; i++) await redis.eval(LUA.closeNow, [ballotKey(rid, qid, runId, i)], [String(t)]).catch(() => {});
        }
        const reveal = key.items.map(k => ({ answer: k.answer, explain: k.explain || '' }));
        await fb.update(runPath(rid, qid, runId), { status: 'closed', closedAt: t, reveal });
        return { closed: true };
    }
    // 마감이 지난 회차를 누구든(그 반 학생, 교사) 마감 처리(정답 공개)하게 하는 길. 마감 전이면 409
    router.post('/rooms/:rid/quizzes/:qid/runs/:runId/sync', auth.student(), wrap(async (req, res) => {
        const { rid, qid, runId } = req.params;
        U.check(req.student.rid === rid, 403, 'other_room', '다른 반의 퀴즈입니다.');
        await rate(`${rid}:${req.student.no}`, 'quizA', RATE.answerPerSec);
        const run = await fb.get(runPath(rid, qid, runId));
        U.check(run && run.mode === 'self', 404, 'not_found', '회차가 없습니다.');
        res.json(await finishSelf(rid, qid, runId, run, false));
    }));

    // ===== 학생: 답 내기 =====
    // body {idx, answer, reqId}. 같은 reqId 로 같은 답을 다시 보내면 처음 결과(재전송), 다른 답이면 409
    router.post('/rooms/:rid/quizzes/:qid/runs/:runId/answer', auth.student(), wrap(async (req, res) => {
        const { rid, qid, runId } = req.params, s = req.student, b = req.body || {}, t = now();
        U.check(s.rid === rid, 403, 'other_room', '다른 반의 퀴즈입니다.');
        await rate(`${rid}:${s.no}`, 'quizA', RATE.answerPerSec);
        U.check(REQ_RE.test(String(b.reqId || '')), 400, 'bad_req', '요청 식별자가 올바르지 않습니다.');
        const run = await fb.get(runPath(rid, qid, runId));
        U.check(run, 404, 'not_found', '회차가 없습니다.');
        U.check(run.status !== 'halted', 503, 'quiz_key_lost', '채점 정보를 잃어 이 회차를 멈췄어요.');
        const idx = Number(b.idx);
        U.check(Number.isInteger(idx) && idx >= 0 && idx < run.count, 400, 'bad_idx', '문항 번호가 올바르지 않습니다.');
        if (run.mode === 'live') {
            await guard(fb, run.lid, rid, t);   // 닫힌 수업, 자동 닫기 지난 수업, 다른 반 거절(Q-T31, Q-T32)
            U.check(run.status === 'open' && run.idx === idx, 409, 'not_current', '지금 풀 문항이 아니에요.');
        }
        const key = await loadKey(rid, qid, runId).catch(async e => { await haltRun(rid, qid, runId); throw e; });
        const item = key.items[idx];
        const ans = cleanAnswer(item, b.answer);
        const bk = ballotKey(rid, qid, runId, idx), field = 's:' + s.sid;
        const r = Number(await redis.eval(LUA.answer, [bk], [field, String(b.reqId), `${b.reqId}|${t}|${s.no}|${ans}`, String(t), ans]));
        if (r === -3) { if (run.mode === 'self') await haltRun(rid, qid, runId); U.fail(503, 'ballot_lost', '답을 받을 수 없어요. 선생님께 알려 주세요.'); }
        U.check(r !== -1, 409, 'closed', '마감됐어요.');
        U.check(r !== -2, 409, 'already_answered', '이미 답했어요. 첫 답만 인정돼요.');
        if (run.mode === 'live') return res.json({ accepted: true, again: r === 2 });   // 마감 전 정오 없음(D-Q03-2)
        const ok = grade(item, item.type === 'mc' ? Number(ans) : ans);
        if (r === 1) {   // 처음 받은 답만 결과 문서에 적는다(재전송은 다시 쓰지 않음)
            const rp = resultPath(rid, qid, runId, s.sid);
            const cur = (await fb.get(rp)) || { answers: {} };
            const answers = { ...(cur.answers || {}), [idx]: { a: ans, ok, at: t } };
            const voided = new Set(run.voided || []);
            await fb.set(rp, { no: s.no, answers, score: Object.entries(answers).reduce((n, [k, v]) => n + (!voided.has(Number(k)) && v.ok ? 1 : 0), 0), updatedAt: t });
        }
        res.json({ accepted: true, correct: ok, again: r === 2 });   // 마감 전에는 정오만, 정답과 해설은 넣지 않음(D-Q02-1)
    }));

    router.use((err, req, res, next) => {
        if (err instanceof U.ClassError) {
            if (err.status === 429 && err.extra?.retryAfter) res.set('Retry-After', String(err.extra.retryAfter));
            return res.status(err.status).json({ error: err.code, message: err.message });
        }
        if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'bad_json', message: '요청 형식이 올바르지 않습니다.' });
        next(err);
    });
    return router;
}

module.exports = { createRouter, LUA, LIMIT, POINTS, keyKey, ballotKey, grade, cleanItem, points, parseVal };
