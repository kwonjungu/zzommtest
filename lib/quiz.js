'use strict';
// 퀴즈 서버(설계서 7-6 확정본, 어드바이저 Q01~Q03). 문항 생성(Solar)은 lib/quiz-gen.js, 이 파일은 원본, 배포 회차, 채점, 실시간 진행.
//
// 정답 지키기(7-6 3항, D-Q02-2)
//   원본 class_rooms/{rid}/quizzes/{qid}           교사만 읽음(정답, 해설, 근거 포함)
//   회차 class_rooms/{rid}/quizzes/{qid}/runs/{runId} 학생이 읽음: 각자 풀기는 문제와 보기만, 실시간은 문항을 두지 않음(지금 문항은 실시간 문서로만, T02)
//   학생 결과 runs/{runId}/students/{sid}            교사, 본인. 마감 전에는 정오와 점수만, 각자 풀기 마감 뒤 reveal(정답, 해설)도 여기에만(T02)
//   실시간 class_lessons/{lid}/quiz/live            지금 문제와 보기, 시작과 마감 시각. 문항 마감 뒤에만 정답과 순위(별명과 점수만)
//   정답 키 Redis class:quiz:{rid}:{qid}:{runId}:key 배포 때 고정. 원본을 고쳐도 진행 중 회차 채점은 그대로
//   원표 Redis class:quiz:{rid}:{qid}:{runId}:q{idx} 해시. '#start' '#end' '#closed' '#agg' 와 's:<sid>' = "<요청식별자>|<받은시각>|<번호>|<답>"
//
// 공정성(7-6 4항, D-Q02-3, D-Q03-2): 첫 답만 인정, 같은 요청 식별자로 같은 답을 다시 보내면 처음 결과, 다른 답이면 409.
//   마감은 원표 해시의 '#end' 를 Lua 가 서버 시각으로 본다. 교사가 문항을 넘기면 '#end' 를 그 순간으로 당겨 늦은 답을 막는다.
//   실시간은 마감 전 응답에 정오를 담지 않는다(접수만). 각자 풀기는 마감 전 정오만, 정답과 해설은 회차 마감 뒤.
const express = require('express');
const U = require('./shared/util');
const { K, incrEx } = require('./shared/redis');

const LIMIT = { items: 30, q: 300, choice: 100, choices: 6, explain: 300, evidence: 300, short: 30, title: 60, quizzesPerRoom: 200, runsPerQuiz: 100 };
const RATE = { answerPerSec: 5, teacherPerSec: 10, tallyPerMin: 120 };
const LIVE_SEC = { def: 20, min: 5, max: 120 };
const POINTS = { base: 1000, fast: 300, mid: 150 };   // 구간 가점: 처음 3분의 1, 다음 3분의 1, 마지막
const KEEP_SEC = 40 * 86400;
const CLAIM_MS = 30000;   // 넘기기와 마감 차지가 이보다 오래되면 버려진 것으로 보고 다시 차지(장애, 함수 시간 초과)
const TX_DOCS = 20;       // 결과 문서를 트랜잭션 하나에 묶는 수
const REQ_RE = /^[A-Za-z0-9_-]{6,40}$/;
const RUN_TYPES = new Set(['mc', 'ox', 'short']);
const LEVELS = new Set(['쉬움', '보통', '도전']);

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
if redis.call('HGET', KEYS[1], '#closed') then return -1 end
if tonumber(ARGV[4]) >= tonumber(e) then return -1 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[3])
return 1`,
    // 문항 마감을 지금으로 당기기(이미 지났으면 그대로). 원표가 없으면 -3
    // '#closed' 뒤로는 시각과 무관하게 새 답을 받지 않는다: 마감 전에 출발해 늦게 닿은 답이 집계에서 빠진 채 '받음'이 되지 않게
    closeNow: `-- cq:close_now
local e = redis.call('HGET', KEYS[1], '#end')
if not e then return -3 end
if tonumber(ARGV[1]) < tonumber(e) then redis.call('HSET', KEYS[1], '#end', ARGV[1]) end
redis.call('HSET', KEYS[1], '#closed', '1')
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
// 문항 만들기(lib/quiz-gen.js)가 내는 모양 {kind:'mc4'|'ox'|'short'|'pair', question, choices, answer(글), pairs}
// 을 이 서버 모양 {type:'mc'|'ox'|'short'|'pair', q, choices, answer(보기 번호)} 로 바꾼다(T02 형식 통일)
function fromGenerated(it) {
    if (!it || typeof it !== 'object' || it.type || !it.kind) return it;
    const out = { ...it, q: it.question };
    if (it.kind === 'mc4') {
        out.type = 'mc';
        const ch = Array.isArray(it.choices) ? it.choices.map(c => U.str(c, LIMIT.choice)) : [];
        out.choices = ch; out.answer = ch.indexOf(U.str(it.answer, LIMIT.choice));
    } else if (it.kind === 'pair') { out.type = 'pair'; out.answer = undefined; }
    else out.type = it.kind;
    return out;
}
function cleanItem(raw, i) {
    U.check(raw && typeof raw === 'object', 400, 'bad_item', `${i + 1}번 문항 모양이 올바르지 않습니다.`);
    const it = fromGenerated(raw);
    const type = String(it.type || '');
    U.check(['mc', 'ox', 'short', 'pair'].includes(type), 400, 'bad_item', `${i + 1}번 문항 종류가 올바르지 않습니다.`);
    const q = U.str(it.q, LIMIT.q);
    U.check(q, 400, 'bad_item', `${i + 1}번 문제가 비었습니다.`);
    const out = { type, q, explain: U.str(it.explain, LIMIT.explain), evidence: U.str(it.evidence, LIMIT.evidence), checked: it.checked === true };
    if (LEVELS.has(it.level)) out.level = it.level;
    if (typeof it.everyday === 'boolean') out.everyday = it.everyday;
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
    } else if (Array.isArray(it.pairs)) {   // 낱말 짝 묶음(문항 만들기 모양): 낱말 카드용, 회차로 내지 않음
        const pairs = it.pairs.map(p => ({ term: U.str(p && p.term, 40), meaning: U.str(p && p.meaning, LIMIT.choice) })).filter(p => p.term && p.meaning).slice(0, 10);
        U.check(pairs.length >= 2, 400, 'bad_item', `${i + 1}번 낱말 짝은 2개 이상이어야 합니다.`);
        out.pairs = pairs;
    } else {
        out.answer = U.str(it.answer, LIMIT.choice);   // 낱말과 뜻 짝 하나: q 가 낱말, answer 가 뜻(낱말 카드용, 회차로 내지 않음)
        U.check(out.answer, 400, 'bad_item', `${i + 1}번 뜻이 비었습니다.`);
    }
    return out;
}
const norm = s => String(s || '').normalize('NFC').toLowerCase().replace(/\s+/g, '');   // 맥에서 붙여 넣은 조합 풀린 한글도 맞게(R4-3)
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
function runStats(run, results) {
    const field = run.mode === 'live' ? 'live' : 'answers';
    const voided = new Set(run.voided || []);
    let answered = 0, correct = 0;
    for (const result of results) {
        for (const [idx, answer] of Object.entries(result[field] || {})) {
            if (!answer || voided.has(Number(idx))) continue;
            answered++;
            if (answer.ok) correct++;
        }
    }
    return { answered, correctRate: answered ? correct / answered : null };
}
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
    async function rate(id, bucket, max, windowSec = 1) {
        const windowMs = windowSec * 1000, w = Math.floor(now() / windowMs);
        let n;
        try { n = await incrEx(redis, K.rl(id, bucket, w), windowSec + 1); }
        catch { U.fail(503, 'redis_down', '잠시 뒤에 다시 하세요.'); }
        const retryAfter = Math.max(1, Math.ceil(((w + 1) * windowMs - now()) / 1000));
        U.check(n <= max, 429, 'rate_limited', '너무 빨리 보냈어요. 잠깐 기다려 주세요.', { retryAfter });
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

    async function listResults(runP) {
        const docs = [];
        let pageToken;
        do {
            const page = await fb.list(`${runP}/students`, { pageSize: 300, pageToken });
            docs.push(...page.docs);
            pageToken = page.next;
        } while (pageToken);
        return docs;
    }

    // 학생 결과 문서 여럿을 묶음으로 읽고 합쳐 쓴다(트랜잭션이라 동시 집계와 학생 제출이 서로 덮지 않음).
    // rows: [{sid, ...}], make(지금 문서 또는 null, row) 는 새 문서. 다시 시도될 수 있어 make 는 바깥을 바꾸지 않는다
    async function mergeResults(rid, qid, runId, rows, make) {
        const out = [];
        for (let i = 0; i < rows.length; i += TX_DOCS) {
            const part = rows.slice(i, i + TX_DOCS);
            out.push(...await fb.runTransaction(async tx => {
                const curs = await Promise.all(part.map(r => tx.get(resultPath(rid, qid, runId, r.sid))));
                const docs = part.map((r, k) => make(curs[k], r));
                docs.forEach((d, k) => tx.set(resultPath(rid, qid, runId, part[k].sid), d));
                return docs;
            }));
        }
        return out;
    }

    // ===== 교사: 원본 =====
    router.post('/rooms/:rid/quizzes', ...teacher, wrap(async (req, res) => {
        await rate(req.teacher.uid, 'quizT', RATE.teacherPerSec);
        const b = req.body || {};
        const items = Array.isArray(b.items) ? b.items : [];
        U.check(items.length >= 1 && items.length <= LIMIT.items, 400, 'bad_items', `문항은 1개에서 ${LIMIT.items}개까지입니다.`);
        const qid = U.newId('q'), t = now();
        const doc = { title: U.str(b.title, LIMIT.title) || '퀴즈', items: items.map(cleanItem), source: U.str(b.source, 200), createdAt: t, updatedAt: t };
        const roomP = `class_rooms/${req.params.rid}`;
        await fb.runTransaction(async tx => {
            const room = await tx.get(roomP);
            U.check(room && room.status !== 'deleting', 404, 'not_found', '반이 없습니다.');
            const n = Number(room.quizCount) || 0;
            U.check(n < LIMIT.quizzesPerRoom, 409, 'quiz_limit', `퀴즈는 반마다 ${LIMIT.quizzesPerRoom}개까지 만들 수 있습니다.`);
            tx.update(roomP, { quizCount: n + 1 });
            tx.set(quizPath(req.params.rid, qid), doc);
        });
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
        const runLimit = q => U.check((Number(q.runCount) || 0) < LIMIT.runsPerQuiz, 409, 'run_limit', `퀴즈 하나는 ${LIMIT.runsPerQuiz}번까지 낼 수 있습니다.`);
        runLimit(quiz);
        const items = quiz.items || [];
        U.check(items.every(it => RUN_TYPES.has(it.type)), 409, 'pair_not_runnable', '낱말 짝 문항은 낱말 카드로만 씁니다. 회차로 낼 수 없어요.');
        U.check(items.every(it => it.checked === true), 409, 'unchecked_items', '선생님이 확인하지 않은 문항이 있어요. 모두 확인한 뒤 내 주세요.');
        const mode = b.mode === 'live' ? 'live' : 'self';
        const runId = U.newId('n');
        // 실시간은 회차 문서(반 학생이 읽음)에 문항을 두지 않는다. 지금 문항만 실시간 문서로 낸다(T02 D-T02-4)
        const run = { qid, mode, status: 'open', title: quiz.title, count: items.length, createdAt: t, ...(mode === 'self' ? { items: items.map(publicItem) } : {}) };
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
        const key = { items: items.map(it => ({ type: it.type, answer: it.answer, explain: it.explain, n: it.type === 'mc' ? it.choices.length : 0, pub: publicItem(it) })) };
        await redis.set(keyKey(rid, qid, runId), JSON.stringify(key), { ex: KEEP_SEC });
        if (mode === 'self') {
            // 각자 풀기: 문항마다 원표 해시를 미리 만들고 '#end' 에 회차 마감
            for (let i = 0; i < items.length; i++) {
                const bk = ballotKey(rid, qid, runId, i);
                await redis.hset(bk, { '#start': String(t), '#end': String(run.closeAt) });
                await redis.expire(bk, KEEP_SEC);
            }
        }
        await fb.runTransaction(async tx => {
            const cur = await tx.get(quizPath(rid, qid));
            U.check(cur, 404, 'not_found', '퀴즈가 없습니다.');
            runLimit(cur);
            tx.update(quizPath(rid, qid), { runCount: (Number(cur.runCount) || 0) + 1 });
            tx.set(runPath(rid, qid, runId), run);
        });
        res.status(201).json({ runId, run });
    }));

    // 교사는 문항 마감 전에도 응답 수와 보기별 분포를 볼 수 있다. 짧은 답은 응답 수만 센다.
    router.get('/rooms/:rid/quizzes/:qid/runs/:runId/tally', ...teacher, wrap(async (req, res) => {
        await rate(req.teacher.uid, 'quizTally', RATE.tallyPerMin, 60);
        const { rid, qid, runId } = req.params;
        const run = await fb.get(runPath(rid, qid, runId));
        U.check(run, 404, 'not_found', '회차가 없습니다.');
        const rawIdx = req.query.idx;
        const idx = Number(rawIdx);
        U.check(typeof rawIdx === 'string' && /^\d+$/.test(rawIdx) && idx < run.count, 400, 'bad_idx', '문항 번호가 올바르지 않습니다.');
        const key = await loadKey(rid, qid, runId), item = key.items[idx];
        const dist = Array(item.type === 'mc' ? item.n : item.type === 'ox' ? 2 : 0).fill(0);
        const ballots = (await redis.hgetall(ballotKey(rid, qid, runId, idx))) || {};
        let answered = 0;
        for (const [field, value] of Object.entries(ballots)) {
            const ballot = field.startsWith('s:') ? parseVal(value) : null;
            if (!ballot) continue;
            answered++;
            const choice = item.type === 'ox' ? ['O', 'X'].indexOf(ballot.ans) : Number(ballot.ans);
            if (Number.isInteger(choice) && choice >= 0 && choice < dist.length) dist[choice]++;
        }
        res.json({ answered, dist });
    }));

    // ===== 실시간: 문항 마감 집계 =====
    async function finalizeLive(rid, qid, runId, run, idx) {
        const bk = ballotKey(rid, qid, runId, idx);
        const r = Number(await redis.eval(LUA.closeNow, [bk], [String(now())]));
        const lp = livePath(run.lid);
        if (r === -3) {   // 원표 유실: 그 문항만 무효(Q-T21)
            await fb.runTransaction(async tx => {
                const cur = await tx.get(lp);
                if (cur && cur.runId === runId && cur.idx === idx) tx.update(lp, { done: true, voided: true, answer: null, ranking: [] });
            }).catch(() => {});
            return { voided: true };
        }
        const h = (await redis.hgetall(bk)) || {};
        if (String(h['#agg']) === '1') return { already: true };   // Upstash 는 숫자처럼 보이는 값을 숫자로 돌려줄 수 있어 String 으로 비교한다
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
        // 학생 결과 문서에 이 문항 점수 더하기(본인만 읽음). 트랜잭션으로 읽고 써서 동시 집계가 서로 덮지 않게
        const voided = new Set(run.voided || []);
        const docs = await mergeResults(rid, qid, runId, got, (cur, g) => {
            const base = cur || { no: g.no };
            const live = { ...(base.live || {}), [idx]: { ok: g.ok, pts: g.pts } };
            const score = Object.entries(live).reduce((s, [k, v]) => s + (voided.has(Number(k)) ? 0 : Number(v.pts) || 0), 0);
            return { ...base, no: g.no, live, score, updatedAt: now() };
        });
        const totals = got.map((g, i) => ({ no: g.no, sid: g.sid, score: docs[i].score }));
        const ranking = await rankingOf(rid, totals);
        // 실시간 문서가 아직 이 회차의 이 문항일 때만 공개를 적는다(이미 다음 문항으로 넘어갔으면 덮지 않음, T02)
        await fb.runTransaction(async tx => {
            const cur = await tx.get(lp);
            if (!cur || cur.runId !== runId || cur.idx !== idx) return;
            tx.update(lp, { done: true, answer: item.answer, explain: item.explain || '', ranking, counts: { answered: got.length, correct: got.filter(g => g.ok).length } });
        });
        await redis.hset(bk, { '#agg': '1' });   // Firestore 반영이 끝난 뒤에만 표시(실패하면 다시 집계, Q-T23)
        return { answered: got.length };
    }
    // 순위표: 별명과 점수만(sid, 번호는 넣지 않음, Q-T10). 위 10명.
    // 그 번호를 지금 다른 학생이 쓰면(번호 넘기기로 sid 가 바뀜) 옛 점수에 새 학생 별명을 붙이지 않는다(T02)
    async function rankingOf(rid, totals) {
        // 점수가 있는 위 5명만: 이 문서는 학생도 읽어, 작은 반에서 꼴찌까지 담기지 않게(B-L2)
        const top = totals.filter(t => Number(t.score) > 0).sort((a, b) => b.score - a.score).slice(0, 5);
        const acc = (await fb.get(`class_rooms/${rid}/access/now`)) || {};
        const seats = acc.seats || {};
        return Promise.all(top.map(async t => {
            const owner = seats[String(t.no)] && seats[String(t.no)].sid;
            if (t.sid && owner && owner !== t.sid) return { nick: '이전 학생', score: t.score };
            const seat = await fb.get(`class_rooms/${rid}/seats/${t.no}`);
            return { nick: (seat && seat.nick) || '친구', score: t.score };
        }));
    }

    // 다음 문항(앞 문항이 진행 중이면 마감 집계 뒤 시작). 마지막 다음이면 회차를 끝낸다
    router.post('/rooms/:rid/quizzes/:qid/runs/:runId/next', ...teacher, wrap(async (req, res) => {
        await rate(req.teacher.uid, 'quizT', RATE.teacherPerSec);
        const { rid, qid, runId } = req.params, t = now();
        const run = await fb.get(runPath(rid, qid, runId));
        U.check(run && run.mode === 'live', 404, 'not_found', '실시간 회차가 없습니다.');
        U.check(run.status === 'open', 409, 'run_closed', '끝난 회차입니다.');
        await guard(fb, run.lid, rid, t);
        const key = await loadKey(rid, qid, runId).catch(async e => { await haltRun(rid, qid, runId); throw e; });
        const from = run.idx;
        // 화면은 지금 보고 있는 문항 번호(from)를 함께 보낸다. 두 번 누르면 두 번째는 번호가 어긋나 409(T02 실시간 진행 경합)
        const want = (req.body || {}).from;
        if (want !== undefined) U.check(Number(want) === from, 409, 'already_advanced', '이미 다음 문항으로 넘어갔어요.');
        // 넘기기를 먼저 원자로 차지한다: 동시에 들어온 요청 가운데 하나만 넘긴다.
        // 차지한 요청이 장애나 시간 초과로 죽으면 표시가 남으므로, CLAIM_MS 지난 차지는 다시 차지한다(집계는 되풀이해도 같은 결과)
        const runP = runPath(rid, qid, runId), lp = livePath(run.lid), claimAt = now();
        const isMine = cur => !!cur && cur.status === 'open' && cur.idx === from && cur.advancing === from && cur.advancingAt === claimAt;
        const claimed = await fb.runTransaction(async tx => {
            const cur = await tx.get(runP);
            if (!cur || cur.status !== 'open' || cur.idx !== from) return false;
            if (cur.advancing !== undefined && cur.advancing !== null && claimAt - (Number(cur.advancingAt) || 0) < CLAIM_MS) return false;
            tx.update(runP, { advancing: from, advancingAt: claimAt });
            return true;
        });
        U.check(claimed, 409, 'already_advanced', '이미 다음 문항으로 넘어갔어요.');
        // 회차와 실시간 문서를 한 트랜잭션으로 바꾼다: 둘이 어긋난 채 남지 않고, 차지를 빼앗긴 늦은 요청은 아무것도 쓰지 못한다
        const commit = (runPatch, writeLive) => fb.runTransaction(async tx => {
            const cur = await tx.get(runP), live = await tx.get(lp);
            U.check(isMine(cur), 409, 'already_advanced', '이미 다음 문항으로 넘어갔어요.');
            tx.update(runP, { ...runPatch(cur), advancing: null, advancingAt: null });
            writeLive(tx, live);
        });
        try {
            if (from >= 0) await finalizeLive(rid, qid, runId, run, from);
            const idx = from + 1;
            if (idx >= run.count) {
                const results = (await listResults(runP)).map(d => d.data);
                await commit(cur => ({ status: 'closed', closedAt: t, stats: runStats(cur, results) }), (tx, live) => {
                    if (live && live.runId === runId) tx.update(lp, { finished: true });
                });
                return res.json({ finished: true });
            }
            // 차지를 빼앗겼으면 이미 열린 문항의 원표 시각을 다시 쓰지 않는다
            U.check(isMine(await fb.get(runP)), 409, 'already_advanced', '이미 다음 문항으로 넘어갔어요.');
            const bk = ballotKey(rid, qid, runId, idx), endAt = t + run.seconds * 1000;
            await redis.hset(bk, { '#start': String(t), '#end': String(endAt), '#dur': String(run.seconds * 1000) });
            await redis.expire(bk, KEEP_SEC);
            // 실시간 문서에는 지금 문제와 보기만(문항은 회차 문서가 아니라 정답 키의 공개 부분에서, 정답은 마감 뒤 finalizeLive 가 적음)
            const pub = key.items[idx] && key.items[idx].pub;
            await commit(() => ({ idx }), tx => tx.set(lp, { runId, qid, idx, total: run.count, item: pub || null, startAt: t, endAt, done: false }));
            res.json({ idx, endAt });
        } catch (e) {
            await fb.runTransaction(async tx => { if (isMine(await tx.get(runP))) tx.update(runP, { advancing: null, advancingAt: null }); }).catch(() => {});
            throw e;
        }
    }));
    // 지금 문항을 마감 시각 전에 닫고 정답과 순위 공개
    // 실시간 그만하기: 지금 문항을 마감 집계한 뒤 회차를 닫는다. 남은 문항은 열지 않는다(D3). 이미 닫혔으면 그대로 200
    router.post('/rooms/:rid/quizzes/:qid/runs/:runId/close', ...teacher, wrap(async (req, res) => {
        await rate(req.teacher.uid, 'quizT', RATE.teacherPerSec);
        const { rid, qid, runId } = req.params, t = now(), runP = runPath(rid, qid, runId);
        const run = await fb.get(runP);
        U.check(run && run.mode === 'live', 404, 'not_found', '실시간 회차가 없습니다.');
        if (run.status !== 'open') return res.json({ closed: true });
        if (run.idx >= 0) await finalizeLive(rid, qid, runId, run, run.idx);
        const lp = livePath(run.lid);
        await fb.runTransaction(async tx => {
            const cur = await tx.get(runP), live = await tx.get(lp);
            if (!cur || cur.status !== 'open') return;
            tx.update(runP, { status: 'closed', closedAt: t, advancing: null, advancingAt: null });
            if (live && live.runId === runId) tx.update(lp, { finished: true });
        });
        res.json({ closed: true });
    }));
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
        await rate(req.teacher.uid, 'quizT', RATE.teacherPerSec);   // A-L4
        const { rid, qid, runId } = req.params, idx = Number((req.body || {}).idx);
        const runP = runPath(rid, qid, runId);
        const run0 = await fb.runTransaction(async tx => {
            const cur = await tx.get(runP);
            U.check(cur, 404, 'not_found', '회차가 없습니다.');
            U.check(Number.isInteger(idx) && idx >= 0 && idx < cur.count, 400, 'bad_idx', '문항 번호가 올바르지 않습니다.');
            const voided = [...new Set([...(cur.voided || []), idx])];
            tx.update(runP, { voided });
            return { ...cur, voided };
        });
        // 점수 다시 셈: 묶음 트랜잭션마다 회차(최신 무효 목록)와 학생 결과를 함께 읽고 쓴다(C-L3).
        // 동시에 들어온 다른 무효나 학생 답이 있어도 마지막에 쓴 점수가 최신 상태를 따른다
        const ids = (await listResults(runP)).map(d => d.id), totals = [];
        let run = run0;
        for (let i = 0; i < ids.length; i += TX_DOCS) {
            const part = ids.slice(i, i + TX_DOCS);
            const got = await fb.runTransaction(async tx => {
                const cur = (await tx.get(runP)) || run;
                const voided = new Set(cur.voided || []);
                const docs = await Promise.all(part.map(id => tx.get(`${runP}/students/${id}`)));
                const out = [];
                docs.forEach((d, k) => {
                    if (!d) return;
                    const part2 = cur.mode === 'live' ? d.live || {} : d.answers || {};
                    const score = Object.entries(part2).reduce((n, [key, v]) => n + (voided.has(Number(key)) ? 0 : cur.mode === 'live' ? Number(v.pts) || 0 : v.ok ? 1 : 0), 0);
                    tx.set(`${runP}/students/${part[k]}`, { ...d, score });
                    out.push({ no: d.no, sid: part[k], score, d: { ...d, score } });
                });
                return { cur, out };
            });
            run = got.cur; totals.push(...got.out);
        }
        // 닫힌 회차의 반 정답률(stats)도 최신 무효 목록으로 다시 적는다
        if (run.stats) await fb.runTransaction(async tx => { const cur = await tx.get(runP); if (cur) tx.update(runP, { stats: runStats(cur, totals.map(t => t.d)) }); });
        if (run.mode === 'live') await fb.update(livePath(run.lid), { ranking: await rankingOf(rid, totals.map(({ no, sid, score }) => ({ no, sid, score }))), voidedIdx: run.voided || [] }).catch(() => {});
        res.json({ voided: run.voided || [] });
    }));

    // ===== 각자 풀기 마감: 정답과 해설 공개(D-Q02-1) =====
    // 정답과 해설은 반 공통 회차 문서가 아니라 students/{sid} 에만 적는다(T02). 답을 안 낸 지금 반 학생에게도 자기 문서로.
    // 마감(원표 '#end' 당기기)이 하나라도 실패하면 공개하지 않는다: 공개와 새 답 접수가 함께 일어나면 안 된다.
    // 원표가 접수의 기준이다: 원표에는 있는데 결과 문서에 없는 답(접수 뒤 저장 실패)은 여기서 채점해 채운다.
    async function finishSelf(rid, qid, runId, run, byTeacher) {
        if (run.status === 'closed' && run.revealedAt) return { closed: true };
        U.check(byTeacher || now() >= Number(run.closeAt), 409, 'run_open', '아직 마감 전이에요.');
        // 마감 처리는 한 요청만 한다. 마감 순간 반 전체가 sync 를 불러도 나머지는 바로 끝난다
        const runP = runPath(rid, qid, runId), claimAt = now();
        const taken = r => Number(r.finishing) > 0 && claimAt - Number(r.finishing) < CLAIM_MS;
        const busy = () => {
            U.check(!byTeacher, 409, 'closing', '지금 마감하고 있어요. 잠시 뒤 다시 확인해 주세요.');
            return { closed: true };   // 학생: 마감 시각이 지나 이미 닫혔고, 정답은 자기 결과 문서로 온다
        };
        if (taken(run)) return busy();
        const claim = await fb.runTransaction(async tx => {
            const cur = await tx.get(runP);
            U.check(cur, 404, 'not_found', '회차가 없습니다.');
            if (cur.status === 'closed' && cur.revealedAt) return { done: true };
            if (taken(cur)) return { busy: true };
            tx.update(runP, { finishing: claimAt });
            return { run: cur };
        });
        if (claim.done) return { closed: true };
        if (claim.busy) return busy();
        try { return await closeAndReveal(rid, qid, runId, claim.run, claimAt); }
        catch (e) {
            await fb.runTransaction(async tx => { const cur = await tx.get(runP); if (cur && cur.finishing === claimAt) tx.update(runP, { finishing: null }); }).catch(() => {});
            throw e;
        }
    }
    async function closeAndReveal(rid, qid, runId, run, claimAt) {
        const runP = runPath(rid, qid, runId), t = now();
        const key = await loadKey(rid, qid, runId).catch(async e => { await haltRun(rid, qid, runId); throw e; });
        const rows = new Map();   // sid → {sid, no, got: {문항: 답}}
        const rowOf = (sid, no) => { if (!rows.has(sid)) rows.set(sid, { sid, no: Number(no) || 0, got: {} }); return rows.get(sid); };
        // 원표를 모두 닫고(이 뒤 새 답은 거절) 받은 답을 읽은 뒤에만 다음으로
        for (let i = 0; i < run.count; i++) {
            const bk = ballotKey(rid, qid, runId, i), item = key.items[i];
            let r, h;
            try { r = Number(await redis.eval(LUA.closeNow, [bk], [String(t)])); h = r === 1 ? await redis.hgetall(bk) : null; }
            catch { U.fail(503, 'close_failed', '마감하지 못했어요. 잠시 뒤 다시 눌러 주세요.'); }
            if (r !== 1 && r !== -3) U.fail(503, 'close_failed', '마감하지 못했어요. 잠시 뒤 다시 눌러 주세요.');
            for (const [f, v] of Object.entries(h || {})) {
                const p = f.startsWith('s:') ? parseVal(v) : null;
                if (p) rowOf(f.slice(2), p.no).got[i] = { a: p.ans, ok: grade(item, item.type === 'mc' ? Number(p.ans) : p.ans), at: p.at };
            }
        }
        await fb.update(runP, { status: 'closed', closedAt: t });   // 이 뒤로는 답 길이 status 로도 막힌다
        const reveal = key.items.map(k => ({ answer: k.answer, explain: k.explain || '' }));
        for (const d of await listResults(runP)) rowOf(d.id, d.data.no);
        const acc = (await fb.get(`class_rooms/${rid}/access/now`)) || {};
        for (const [no, seat] of Object.entries(acc.seats || {})) if (seat && seat.sid) rowOf(seat.sid, no);
        const voided = new Set(run.voided || []);
        const results = await mergeResults(rid, qid, runId, [...rows.values()], (cur, row) => {
            const answers = { ...row.got, ...((cur && cur.answers) || {}) };
            const score = Object.entries(answers).reduce((n, [k, v]) => n + (!voided.has(Number(k)) && v.ok ? 1 : 0), 0);
            return { ...(cur || { no: row.no, updatedAt: t }), answers, score, reveal };
        });
        await fb.runTransaction(async tx => {
            const cur = await tx.get(runP);
            if (cur && cur.finishing === claimAt) tx.update(runP, { revealedAt: now(), finishing: null, stats: runStats(cur, results) });
        });
        return { closed: true };
    }
    // 마감이 지난 회차를 누구든(그 반 학생, 교사) 마감 처리(정답 공개)하게 하는 길. 마감 전이면 409
    router.post('/rooms/:rid/quizzes/:qid/runs/:runId/sync', auth.student(), wrap(async (req, res) => {
        const { rid, qid, runId } = req.params;
        U.check(req.student.rid === rid, 403, 'other_room', '다른 반의 퀴즈입니다.');
        await rate(`${rid}:${req.student.no}`, 'quizA', RATE.answerPerSec);
        const run = await fb.get(runPath(rid, qid, runId));
        U.check(run && run.mode === 'self', 404, 'not_found', '회차가 없습니다.');
        // 마감 전이면 서버 기준 남은 시간을 함께 준다. 기기 시계가 빠른 학생은 이것으로 다시 예약한다(R4-15)
        const left = Number(run.closeAt) - now();
        if (!(run.status === 'closed' && run.revealedAt) && left > 0) return res.status(409).json({ error: 'run_open', message: '아직 마감 전이에요.', left });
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
        U.check(run.status === 'open', 409, 'closed', '마감됐어요.');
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
        // 결과 문서 쓰기: 처음 받았을 때, 그리고 같은 요청 재전송인데 결과 문서에 이 문항이 아직 없을 때(앞서 저장이 실패한 경우 복구, T02).
        // 트랜잭션으로 읽고 써서 같은 학생의 다른 문항 동시 제출이 서로 덮지 않게 한다.
        {
            const rp = resultPath(rid, qid, runId, s.sid);
            const voided = new Set(run.voided || []);
            await fb.runTransaction(async tx => {
                const cur = (await tx.get(rp)) || { answers: {} };
                if (cur.answers && cur.answers[idx]) return;   // 이미 적힘(재전송)
                const answers = { ...(cur.answers || {}), [idx]: { a: ans, ok, at: t } };
                tx.set(rp, { ...cur, no: s.no, answers, score: Object.entries(answers).reduce((n, [k, v]) => n + (!voided.has(Number(k)) && v.ok ? 1 : 0), 0), updatedAt: t });
            });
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

module.exports = { createRouter, LUA, LIMIT, POINTS, CLAIM_MS, keyKey, ballotKey, grade, cleanItem, fromGenerated, points, parseVal };
