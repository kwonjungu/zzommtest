'use strict';
// 퀴즈 게임 공통 엔진(docs/GAME.md). 문제 내기, 채점, 시간, 멈춤, 끝, 개인전과 팀전 나누기, 사건 시간표, 모아 쓰기를 맡는다.
// 게임마다 다른 것(맞힌 뒤 벌어지는 일, 점수, 큰 화면 자료)은 규칙 객체가 맡는다: lib/game-boat.js, lib/game-land.js.
// 새 게임 더하기: 규칙 파일 하나를 만들고(모양은 docs/GAME.md 6장) 아래 RULES 에 한 줄 더한다.
//
// 정답 지키기: 문제와 정답은 Redis 에만 둔다. 학생에게는 자기 차례 문제와 보기만, 답한 뒤에는 정오만 준다.
//   정답과 풀이는 끝난 뒤 판 문서의 review 로만 나간다. 보상 추첨도 서버가 하고, 방울이 언제 터질지 같은 숨은 값은 응답에 담지 않는다.
//
// 저장:
//   Redis class:game:{lid}:{gid}        해시. 한 판의 모든 것
//     #cfg JSON(시작 뒤 안 바뀜)  #t JSON(상태와 사건, 바꿀 때는 CAS)  #hits 먹구름에 맞힌 수  #gift 모두의 선물 점수
//     #np 들어온 수  #tn 편마다 사람 수  #low JSON(뒤처진 쪽, 모아 쓸 때 다시 셈)  #seq 와 l:<n> 최근 소식 고리  #fl 마지막 모아 쓴 때
//     p:<sid> 학생 한 명(JSON)  m:<sid> 편 번호  x:<sid> 친구에게 받은 점수  그 밖은 규칙이 정한 필드(#l0, #map)
//   Redis class:game:{lid}:{gid}:items  문제와 정답
//   Firestore class_lessons/{lid}/quiz/game   모두가 듣는 판 상태(시작, 사건, 멈춤, 끝). 한 판에 15번 안팎
//   Firestore class_lessons/{lid}/quiz/board  선생님 큰 화면만 듣는 판 그림. 1.5초에 한 번까지
//
// 동시 쓰기: 읽고(load) 계산한 뒤 "읽은 값이 그대로일 때만" 한 번에 쓴다(commit). 어긋나면 다시 읽어 계산한다.
const express = require('express');
const crypto = require('node:crypto');
const U = require('./shared/util');
const { incrEx } = require('./shared/redis');

const RULES = { boat: require('./game-boat'), land: require('./game-land') };
const ALL_FIELDS = [...new Set(Object.values(RULES).flatMap(r => r.fields))];

const LIMIT = { items: 40, minItems: 3, q: 200, option: 80, why: 200, title: 60, players: 60, body: '64kb' };
const MIN = { def: 6, min: 3, max: 12 };
const RATE = { studentPerSec: 5, teacherPerSec: 8 };
const FLUSH_MS = 1500;        // 판 문서는 이 간격보다 자주 쓰지 않는다
const WAIT_MS = 3000;         // 틀린 뒤 다음 문제까지(마구 누르기 막기)
const FINAL_MS = 60000;       // 마지막 1분은 모두 두 배
const KEEP_SEC = 86400;       // 하루 뒤 사라짐. 최종 결과와 문제 풀이는 Firestore 에 남는다
const FEED = 24;
const TRIES = 8;
// 사건 시간표: 전체 시간의 이 지점에서 하나씩. special 은 규칙이 가진 사건 가운데 서버가 뽑는다
const SCHEDULE = [[.18, 'special'], [.38, 'boss'], [.58, 'special'], [.76, 'boss']];
const EV_MS = { boss: 40000, special: 25000 };

const gameKey = (lid, gid) => `class:game:${lid}:${gid}`;
const itemsKey = (lid, gid) => `class:game:${lid}:${gid}:items`;
const gamePath = lid => `class_lessons/${lid}/quiz/game`;
const boardPath = lid => `class_lessons/${lid}/quiz/board`;
const GID_RE = /^g[a-z0-9]{14}$/;

const LUA = {
    // 여러 필드를 순서대로 읽는다(없으면 빈 글)
    load: `-- zz:game_load
local out = {}
for i = 1, #ARGV do
  local v = redis.call('HGET', KEYS[1], ARGV[i])
  if v then out[i] = v else out[i] = '' end
end
return out`,
    // 확인하고 한 번에 쓰기.
    // ARGV = 지금, 모아쓰기 간격, 소식('' 이면 없음), 확인 수, (필드, 읽은 값)*, 쓰기 수, (필드, 새 값)*, 더하기 수, (필드, 더할 값)*
    // 0 = 그 사이 바뀜(다시 읽어야 함), 1 = 씀, 2 = 쓰고 모아쓰기 차례도 맡음
    commit: `-- zz:game_commit
local k = KEYS[1]
local i = 4
local c = tonumber(ARGV[i])
i = i + 1
for j = 1, c do
  local v = redis.call('HGET', k, ARGV[i])
  if not v then v = '' end
  if v ~= ARGV[i + 1] then return 0 end
  i = i + 2
end
c = tonumber(ARGV[i])
i = i + 1
for j = 1, c do
  redis.call('HSET', k, ARGV[i], ARGV[i + 1])
  i = i + 2
end
c = tonumber(ARGV[i])
i = i + 1
for j = 1, c do
  redis.call('HINCRBY', k, ARGV[i], ARGV[i + 1])
  i = i + 2
end
if ARGV[3] ~= '' then
  local n = redis.call('HINCRBY', k, '#seq', 1)
  redis.call('HSET', k, 'l:' .. tostring(n % ${FEED}), tostring(n) .. '|' .. ARGV[3])
end
local gap = tonumber(ARGV[2])
if gap > 0 then
  local last = tonumber(redis.call('HGET', k, '#fl') or '0')
  if tonumber(ARGV[1]) - last >= gap then
    redis.call('HSET', k, '#fl', ARGV[1])
    return 2
  end
end
return 1`
};

// 값 앞에 'a:' 를 붙여 둔다: Upstash 는 JSON 처럼 보이는 값을 풀어서 돌려주어 '읽은 값 그대로' 비교가 어긋난다(polls.js 와 같은 까닭)
const pack = v => 'a:' + JSON.stringify(v);
const unpack = s => { const t = String(s || ''); if (!t.startsWith('a:')) return null; try { return JSON.parse(t.slice(2)); } catch { return null; } };
const num = v => Number(v) || 0;

// ---- 문제 검사 ---- { question, options[2~4], answer(보기 번호 0부터, 또는 보기 글 그대로), why? }
function cleanItem(it, i) {
    U.check(it && typeof it === 'object', 400, 'bad_item', `${i + 1}번 문제 모양이 올바르지 않습니다.`);
    const question = U.str(it.question, LIMIT.q);
    U.check(question, 400, 'bad_item', `${i + 1}번 문제가 비었습니다.`);
    const options = (Array.isArray(it.options) ? it.options : []).map(o => U.str(typeof o === 'number' ? String(o) : o, LIMIT.option));
    U.check(options.length >= 2 && options.length <= 4 && options.every(Boolean), 400, 'bad_item', `${i + 1}번 보기는 2개에서 4개까지 채워 주세요.`);
    const answer = typeof it.answer === 'number' ? it.answer : options.indexOf(U.str(it.answer, LIMIT.option));
    U.check(Number.isInteger(answer) && answer >= 0 && answer < options.length, 400, 'bad_item', `${i + 1}번 정답이 보기에 없습니다.`);
    return { question, options, answer, why: U.str(it.why, LIMIT.why) };
}

function shuffle(a, rand) {
    const b = a.slice();
    for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; }
    return b;
}
const secureRand = () => crypto.randomInt(0, 2 ** 32) / 2 ** 32;

// 다음 문제: 틀렸던 문제가 돌아올 차례면 그것, 아니면 자기만의 차례(한 바퀴 돌면 다시 섞음)
function nextQuestion(p, n, rand) {
    const due = p.back.findIndex(b => b.at <= p.turn);
    if (due >= 0) { p.q = p.back.splice(due, 1)[0].q; return; }
    if (p.pos >= p.ord.length) {
        const last = p.q;
        p.ord = shuffle([...Array(n).keys()], rand); p.pos = 0;
        if (n > 1 && p.ord[0] === last) p.ord.push(p.ord.shift());
    }
    p.q = p.ord[p.pos++];
}

function createRouter({ fb, redis, auth, lessonGuard, now = Date.now, rand = secureRand }) {
    const router = express.Router();
    router.use(express.json({ limit: LIMIT.body }));
    const lessons = require('./lessons');
    const guard = lessonGuard || lessons.assertLessonWritable;
    const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(e => {
        if (!(e instanceof U.ClassError)) return next(e);
        if (e.extra?.retryAfter) res.set('Retry-After', String(e.extra.retryAfter));
        res.status(e.status).json({ error: e.code, message: e.message, ...(e.extra || {}) });
    });
    async function rate(id, bucket, max) {
        let n;
        try { n = await incrEx(redis, `class:rl:${bucket}:${id}:${Math.floor(now() / 1000)}`, 2); }
        catch { U.fail(503, 'redis_down', '잠시 뒤에 다시 하세요.'); }
        U.check(n <= max, 429, 'rate_limited', '너무 빨리 눌렀어요. 잠깐 기다려 주세요.', { retryAfter: 1 });
    }
    router.param('lid', (req, res, next, v) => U.LID_RE.test(v) ? next() : res.status(404).json({ error: 'not_found', message: '수업이 없습니다.' }));
    router.param('gid', (req, res, next, v) => GID_RE.test(v) ? next() : res.status(404).json({ error: 'not_found', message: '게임이 없습니다.' }));

    // 같은 함수 안에서 잠깐 기억해 저장소 읽기를 줄인다. 문제는 판이 끝날 때까지 안 바뀌고, 수업 열림 확인은 5초만 믿는다
    const itemCache = new Map(), guardCache = new Map();
    const remember = (m, k, v) => { if (m.size > 50) m.delete(m.keys().next().value); m.set(k, v); return v; };
    async function loadItems(lid, gid) {
        const k = itemsKey(lid, gid);
        if (itemCache.has(k)) return itemCache.get(k);
        const v = unpack(await redis.get(k));
        U.check(Array.isArray(v?.items), 503, 'game_lost', '게임 정보를 잃었어요. 선생님이 새 게임을 열어 주세요.');
        return remember(itemCache, k, v);
    }
    async function lessonOpen(lid, rid) {
        const k = `${lid}:${rid}`, t = now();
        if (t - (guardCache.get(k) ?? -1e15) < 5000) return;
        await guard(fb, lid, rid, t);
        remember(guardCache, k, t);
    }

    async function load(lid, gid, fields) {
        const r = await redis.eval(LUA.load, [gameKey(lid, gid)], fields);
        const o = {}; fields.forEach((f, i) => { o[f] = String(r[i] ?? ''); });
        return o;
    }
    // checks: {필드: 읽은 값}, sets: {필드: 새 값}, incr: {필드: 더할 수}, feed: 큰 화면 소식 하나
    async function commit(lid, gid, { checks = {}, sets = {}, incr = {}, feed = null, flush = true } = {}) {
        const C = Object.entries(checks), S = Object.entries(sets), I = Object.entries(incr).filter(([, v]) => Math.round(v));
        const args = [now(), flush ? FLUSH_MS : 0, feed ? JSON.stringify(feed) : '', C.length, ...C.flat(), S.length, ...S.flat(), I.length, ...I.flatMap(([f, v]) => [f, Math.round(v)])];
        return Number(await redis.eval(LUA.commit, [gameKey(lid, gid)], args.map(String)));
    }

    // 규칙에 넘기는 주변 정보
    function context(cfg, t, h, extra = {}) {
        const ev = t.ev && t.ev.until > now() ? t.ev : null;
        return { rule: RULES[cfg.kind], cfg, t, h, rand, now: now(), low: unpack(h['#low']) || {}, ev: ev ? ev.k : '', mult: ev && (ev.k === 'double' || ev.k === 'final') ? 2 : 1, ...extra };
    }
    const scoreOf = (p, x, gift) => p.sc + num(x) + Math.max(0, num(gift) - num(p.g0));

    const myScore = (p, c, h, sid) => c.rule.score ? c.rule.score(p, c) : scoreOf(p, h['x:' + sid], h['#gift']);

    // 학생이 보는 자기 상태. 정답과 숨은 추첨 값은 없다
    function meView(p, c, items, h, sid) {
        const { cfg, t } = c;
        const out = { status: t.st, nick: p.nick, at: c.now };
        if (!cfg.kind) return out;
        Object.assign(out, { score: myScore(p, c, h, sid), ok: p.ok, streak: p.st, ix: p.ix, team: cfg.mode === 'team' ? num(h['m:' + sid]) : null, turn: p.turn, world: c.rule.world(p, c) });
        if (t.st === 'end') return { ...out, ...finalOf(p, c, h, sid) };
        if (p.ph === 'play') out.play = { ...c.rule.view(p, c), n: p.play.n };
        else {
            const it = items[p.q], tried = p.w[p.q] || [];
            // 다시 만난 문제는 앞서 고른 틀린 보기를 흐리게 해 준다. 늘 둘 이상은 남긴다
            out.item = { question: it.question, options: it.options, again: p.f[p.q] === 0, off: tried.slice(0, Math.max(0, it.options.length - 2)), wait: Math.max(0, num(p.wait) - c.now) };
        }
        return out;
    }
    // 끝난 뒤 내 결과. 고르던 중이면 그때까지 얻은 것을 그대로 쳐 준다. 이름은 모두 하나씩 받는다
    function finalOf(p, c, h, sid) {
        const left = p.ph === 'play' ? c.rule.settle(p, c) : 0;
        const medal = c.rule.medal(p) || (p.ms >= 6 ? ['집중왕', `${p.ms}문제를 잇달아 맞혔어요`]
            : p.re >= 2 ? ['끈기왕', `틀렸던 문제를 ${p.re}번 다시 맞혔어요`]
                : p.ok >= 5 ? ['든든한 친구', `${p.ok}문제를 맞혀 힘을 보탰어요`] : ['함께한 친구', '끝까지 함께했어요']);
        return { score: myScore(p, c, h, sid) + left, medal: { name: medal[0], text: medal[1] } };
    }
    function newPlayer(ix, no, nick, n, gift) {
        // sc 점수, ok/bad 맞고 틀린 수, st/ms 잇달아 맞힌 수와 최고, re 다시 만나 맞힌 수, ord/pos 문제 차례, back 돌아올 문제, w 틀린 보기, f 첫 시도 정오
        const p = { ix, no, nick, sc: 0, g0: num(gift), ok: 0, bad: 0, st: 0, ms: 0, re: 0, best: 0, turn: 0, ph: 'q', q: -1, ord: [], pos: 0, back: [], w: {}, f: {}, wait: 0, play: null, last: null, at: now() };
        nextQuestion(p, n, rand);
        return p;
    }
    const publicCfg = cfg => ({ kind: cfg.kind || '', mode: cfg.mode || '', teams: cfg.teams || 0 });
    const publicT = t => ({ status: t.st, endAt: t.end || 0, left: t.left || 0, dur: t.dur || 0, ev: t.ev || null, past: t.past || null });
    // 판 문서와 판 그림은 지금 판(문서의 gid)일 때만 쓴다. 다른 기기에서 새 판을 열었거나 옛 창이 늦게 쓰면 버린다(감사 C-L1)
    const mine = (path, gid, data, merge) => fb.runTransaction(async tx => {
        const cur = await tx.get(path);
        if (!cur || cur.gid !== gid) return false;
        if (merge) tx.update(path, data); else tx.set(path, { ...data, gid });
        return true;
    });
    const writeGame = (lid, gid, cfg, t, extra = {}) => mine(gamePath(lid), gid, { at: now(), ...publicCfg(cfg), ...publicT(t), ...extra }, true);
    const writeBoard = (lid, gid, data) => mine(boardPath(lid), gid, data, false);

    async function readAll(lid, gid) {
        const h = (await redis.hgetall(gameKey(lid, gid))) || {};
        const cfg = unpack(h['#cfg']), t = unpack(h['#t']);
        U.check(cfg && t, 503, 'game_lost', '게임 정보를 잃었어요. 새 게임을 열어 주세요.');
        const players = Object.entries(h).filter(([f]) => f.startsWith('p:')).map(([f, v]) => ({ sid: f.slice(2), p: unpack(v), team: num(h['m:' + f.slice(2)]) })).filter(x => x.p).sort((a, b) => a.p.ix - b.p.ix);
        return { h, cfg, t, players };
    }

    // ===== 선생님 =====
    async function ownLesson(req) {
        const lesson = await fb.get(`class_lessons/${req.params.lid}`);
        U.check(lesson, 404, 'not_found', '수업이 없습니다.');
        const room = await fb.get(`class_rooms/${lesson.rid}`);
        U.check(room && room.owner === req.teacher.uid, 403, 'not_owner', '이 반의 선생님만 할 수 있습니다.');
        await lessons.assertConsent(fb, req.teacher.uid);
        return lesson;
    }
    // 새 판 열기(문제만 정해짐. 게임과 편은 시작할 때). body {items, title} 또는 {from: 앞 판 gid}
    router.post('/lessons/:lid/games', auth.teacher(), wrap(async (req, res) => {
        const lid = req.params.lid, b = req.body || {}, lesson = await ownLesson(req);
        await rate(req.teacher.uid, 'gameT', RATE.teacherPerSec);
        await guard(fb, lid, lesson.rid, now());
        const busy = cur => U.check(!cur || !['run', 'pause'].includes(cur.status), 409, 'game_running', '지금 하는 게임을 끝낸 뒤 새로 열어 주세요.');
        busy(await fb.get(gamePath(lid)));
        let items, title = U.str(b.title, LIMIT.title);
        if (b.from !== undefined) {
            U.check(GID_RE.test(String(b.from)), 400, 'bad_from', '앞 게임을 찾지 못했어요.');
            const old = await loadItems(lid, b.from); items = old.items; title = title || old.title;
        } else {
            const raw = Array.isArray(b.items) ? b.items : [];
            U.check(raw.length >= LIMIT.minItems && raw.length <= LIMIT.items, 400, 'bad_items', `문제는 ${LIMIT.minItems}개에서 ${LIMIT.items}개까지예요.`);
            items = raw.map(cleanItem);
        }
        const gid = U.newId('g'), k = gameKey(lid, gid), cfg = { rid: lesson.rid, n: items.length, gid }, t = { st: 'ready' };
        await redis.hset(`class:lessonkeys:${lid}`, { [k]: '1', [itemsKey(lid, gid)]: '1' });   // 정리 작업(lib/purge.js)이 지울 키
        await redis.expire(`class:lessonkeys:${lid}`, 60 * 86400);
        await redis.set(itemsKey(lid, gid), pack({ items, title }), { ex: KEEP_SEC });
        await redis.hset(k, { '#cfg': pack(cfg), '#t': pack(t) });
        await redis.expire(k, KEEP_SEC);
        // 판 문서는 트랜잭션으로 바꾼다: 두 기기에서 동시에 열어도 하나만 지금 판이 되고, 하는 중인 판은 덮지 않는다(감사 C-L1)
        await fb.runTransaction(async tx => {
            busy(await tx.get(gamePath(lid)));
            tx.set(gamePath(lid), { gid, title, count: items.length, at: now(), ...publicCfg(cfg), ...publicT(t) });
            tx.set(boardPath(lid), { gid, at: now(), count: 0, crew: [] });
        });
        res.status(201).json({ gid });
    }));

    // body {op:'start', kind, mode:'solo'|'team', teams:2~4, minutes} | {op:'pause'|'resume'|'add'|'end'}
    router.post('/lessons/:lid/games/:gid/control', auth.teacher(), wrap(async (req, res) => {
        const { lid, gid } = req.params, b = req.body || {}, lesson = await ownLesson(req);
        await rate(req.teacher.uid, 'gameT', RATE.teacherPerSec);
        const op = String(b.op || '');
        if (op === 'end') { await finish(lid, gid); return res.json({ ok: true }); }
        const doc = await fb.get(gamePath(lid));
        U.check(doc && doc.gid === gid, 409, 'game_replaced', '다른 화면에서 새 게임을 열었어요. 그 게임으로 해 주세요.');
        await guard(fb, lid, lesson.rid, now());
        for (let i = 0; i < TRIES; i++) {
            const { h, cfg, t, players } = await readAll(lid, gid), at = now();
            const sets = {}, checks = { '#t': h['#t'] };
            let nt, ncfg = cfg;
            if (op === 'start') {
                U.check(t.st === 'ready', 409, 'already_started', '이미 시작했어요.');
                U.check(Object.hasOwn(RULES, String(b.kind)), 400, 'bad_kind', '게임을 골라 주세요.');
                U.check(players.length >= 1, 409, 'no_players', '학생이 한 명이라도 들어온 뒤 시작해 주세요.');
                const mode = b.mode === 'team' ? 'team' : 'solo', teams = mode === 'team' ? U.clamp(Math.round(num(b.teams) || 2), 2, 4) : 0;
                U.check(players.length >= teams, 409, 'few_players', `${teams}팀으로 나누려면 학생이 ${teams}명 이상이어야 해요.`);
                const dur = U.clamp(num(b.minutes) || MIN.def, MIN.min, MIN.max) * 60000;
                nt = { st: 'run', end: at + dur, dur, i: 0, id: 0, ev: null };
                // 편 나누기: 섞은 차례로 하나씩 돌려 담아 많아야 한 명 차이
                const size = Array(teams).fill(0);
                if (teams) {
                    shuffle(players, rand).forEach((x, k) => { x.team = k % teams; size[x.team]++; sets['m:' + x.sid] = x.team; });
                    sets['#tn'] = pack(size);
                }
                ncfg = { ...cfg, kind: b.kind, mode, teams };
                const first = RULES[b.kind].start(players.map(x => ({ ix: x.p.ix, team: x.team })), { ...context(ncfg, nt, h), minutes: dur / 60000, size });
                ncfg = { ...ncfg, ...first.cfg };
                Object.assign(sets, first.sets, { '#cfg': pack(ncfg) });
                checks['#np'] = h['#np'] || '';   // 나누는 사이 들어온 학생이 편 없이 남지 않게
            } else if (op === 'pause') {
                U.check(t.st === 'run', 409, 'not_running', '게임이 진행 중이 아니에요.');
                nt = { ...t, st: 'pause', left: Math.max(1000, t.end - at), pausedAt: at };
            } else if (op === 'resume') {
                U.check(t.st === 'pause', 409, 'not_paused', '멈춘 게임이 아니에요.');
                nt = { ...t, st: 'run', end: at + t.left, left: 0, ev: t.ev ? { ...t.ev, until: t.ev.until + (at - t.pausedAt) } : null };
            } else if (op === 'add') {
                U.check(t.st === 'run' || t.st === 'pause', 409, 'not_running', '게임이 진행 중이 아니에요.');
                U.check(t.dur + 60000 <= MIN.max * 60000, 409, 'too_long', `한 판은 ${MIN.max}분까지예요.`);
                // 마지막 1분이 이미 시작했으면 거두고, 새 마지막 1분에 다시 연다
                nt = { ...t, dur: t.dur + 60000, ...(t.st === 'run' ? { end: t.end + 60000 } : { left: t.left + 60000 }), ...(t.ev?.k === 'final' ? { ev: null } : {}) };
            } else U.fail(400, 'bad_op', '할 수 없는 일이에요.');
            if (await commit(lid, gid, { checks, sets: { ...sets, '#t': pack(nt) }, flush: false }) === 0) continue;
            await writeGame(lid, gid, ncfg, nt);
            await flush(lid, gid);
            return res.json({ ok: true, ...publicT(nt) });
        }
        U.fail(409, 'busy', '잠시 뒤 다시 눌러 주세요.');
    }));
    // 선생님 화면이 부르는 길: 학생이 조용해도 사건 시작과 끝, 시간 끝을 챙기고 판을 다시 모아 쓴다
    router.post('/lessons/:lid/games/:gid/tick', auth.teacher(), wrap(async (req, res) => {
        const { lid, gid } = req.params;
        await ownLesson(req);
        await rate(req.teacher.uid, 'gameT', RATE.teacherPerSec);
        const h = await load(lid, gid, ['#t', '#done']);
        if (h['#done']) return res.json({ ok: true, now: now() });
        U.check(h['#t'], 503, 'game_lost', '게임 정보를 잃었어요. 새 게임을 열어 주세요.');
        if (await commit(lid, gid) === 2) await flush(lid, gid);
        res.json({ ok: true, now: now() });
    }));

    // ===== 시간표와 사건 =====
    // 지금 바뀌어야 할 시간표를 돌려준다. 바뀔 것이 없으면 null
    function advance(cfg, t, hits, players) {
        const at = now(), boss = t.ev?.k === 'boss';
        if (boss && hits >= t.ev.need) return { ...t, ev: null, past: { k: 'bossWin', id: t.ev.id } };
        if (t.ev && at >= t.ev.until) return { ...t, ev: null, past: { k: boss ? 'bossLose' : 'over', id: t.ev.id } };
        if (t.ev) return null;
        if (t.end - at <= FINAL_MS) return { ...t, i: SCHEDULE.length, id: t.id + 1, ev: { k: 'final', id: t.id + 1, until: t.end } };
        const [frac, kind] = SCHEDULE[t.i] || [];
        if (!kind || (t.dur - (t.end - at)) / t.dur < frac) return null;
        const ms = Math.min(EV_MS[kind], t.end - FINAL_MS - at);
        if (ms < 15000) return { ...t, i: t.i + 1 };   // 마지막 1분과 겹치면 건너뜀
        const pool = RULES[cfg.kind].events.filter(e => e !== t.was);
        const k = kind === 'boss' ? 'boss' : pool[Math.floor(rand() * pool.length)];
        // 먹구름 힘: 요즘 1분 안에 움직인 학생 수에 맞춘다. 누구의 정답이든 똑같이 한 번
        const active = players.filter(x => at - num(x.p.at) < 60000).length || 1;
        return { ...t, i: t.i + 1, id: t.id + 1, was: kind === 'boss' ? t.was : k, ev: { k, id: t.id + 1, until: at + ms, ...(k === 'boss' ? { need: Math.max(3, Math.ceil(active * 1.5)) } : {}) } };
    }

    // 모아 쓰기: Redis 해시를 한 번 읽어 사건을 넘기고 큰 화면 문서를 한 번 쓴다
    async function flush(lid, gid) {
        for (let i = 0; i < 6; i++) {
            const all = await readAll(lid, gid), { h, cfg, t, players } = all;
            if (t.st === 'ready') return writeBoard(lid, gid, { at: now(), count: players.length, crew: players.slice(-40).map(x => x.p.nick) });
            if (t.st === 'end') return h['#done'] ? null : publishEnd(lid, gid, all);
            if (t.st === 'run' && now() >= t.end) return finish(lid, gid);
            const nt = t.st === 'run' ? advance(cfg, t, num(h['#hits']), players) : null;
            if (!nt) return writeBoard(lid, gid, await boardOf(lid, gid, all));
            const won = nt.past?.k === 'bossWin' && nt.past.id !== t.past?.id;
            const g = won ? RULES[cfg.kind].gift(players.map(x => ({ ix: x.p.ix, team: x.team })), context(cfg, nt, h)) : {};
            const r = await commit(lid, gid, { checks: { '#t': h['#t'], ...g.checks }, sets: { ...g.sets, '#t': pack(nt), ...(nt.ev && nt.ev.id !== t.ev?.id ? { '#hits': 0 } : {}) }, incr: g.incr, flush: false });
            // 바뀐 것이 모두에게 보일 때만 판 문서를 쓴다. 그 뒤 바뀐 값으로 다시 읽어 큰 화면을 쓴다
            if (r && (nt.ev?.id !== t.ev?.id || nt.past?.id !== t.past?.id)) await writeGame(lid, gid, cfg, nt);
        }
    }
    async function boardOf(lid, gid, { h, cfg, t, players }) {
        const c = context(cfg, t, h);
        const rows = players.map(x => ({ sid: x.sid, ix: x.p.ix, nick: x.p.nick, team: x.team, sc: scoreOf(x.p, h['x:' + x.sid], h['#gift']), p: x.p }));
        const b = c.rule.board(rows, c), lanes = b.lanes || [];
        // 뒤처진 쪽(다음 추첨에 쓰는 도움 바람). 학생에게도 큰 화면에도 나가지 않고 Redis 에만 둔다
        const asc = rows.slice().sort((a, z) => a.sc - z.sc), hi = Math.max(...lanes), lo = Math.min(...lanes);
        const low = { med: asc.length ? asc[Math.floor(asc.length / 2)].sc : 0, team: cfg.mode === 'team' && hi > lo ? lanes.indexOf(lo) : -1, ids: asc.map(r => [r.sid, r.team, r.nick]) };
        await redis.hset(gameKey(lid, gid), { '#low': pack(low) });
        const recent = Object.entries(h).filter(([f]) => f.startsWith('l:')).map(([, v]) => { const s = String(v), k = s.indexOf('|'); return { i: num(s.slice(0, k)), ...(U.parseJson(s.slice(k + 1)) || {}) }; }).sort((a, z) => a.i - z.i).slice(-14);
        return {
            gid, at: now(), count: players.length, ok: rows.reduce((n, r) => n + r.p.ok, 0), hits: num(h['#hits']), recent, ...b,
            // 작은 반에서 꼴찌가 드러나지 않게 뒤쪽 두 명은 늘 빼고, 한 문제도 못 맞힌 학생(땅따먹기는 시작 땅 점수가 있다)도 뺀다
            // 개인전 순위표는 위 다섯 명의 별명과 점수만(땅 주인 번호 ix 는 빼서 지도와 잇지 못하게, 감사 B-M1). 팀전은 팀 점수만 보인다
            top: cfg.mode === 'solo' ? asc.reverse().slice(0, Math.max(1, Math.min(5, rows.length - 2))).filter(r => r.sc > 0 && r.p.ok > 0).map(r => ({ nick: r.nick, sc: r.sc })) : []
        };
    }

    // ===== 끝 =====
    async function finish(lid, gid) {
        for (let i = 0; i < TRIES; i++) {
            const all = await readAll(lid, gid);
            if (all.t.st === 'end') return all.h['#done'] ? null : publishEnd(lid, gid, all);
            const checks = { '#t': all.h['#t'] };
            if (all.t.st === 'ready') {   // 시작 전에 접음
                if (await commit(lid, gid, { checks, sets: { '#t': pack({ st: 'end' }), '#done': 1 }, flush: false })) return writeGame(lid, gid, all.cfg, { st: 'end' });
                continue;
            }
            const nt = { ...all.t, st: 'end', ev: null, end: Math.min(all.t.end, now()) };
            if (await commit(lid, gid, { checks, sets: { '#t': pack(nt) }, flush: false })) return publishEnd(lid, gid, await readAll(lid, gid));
        }
        U.fail(409, 'busy', '잠시 뒤 다시 눌러 주세요.');
    }
    // 마지막 판과 결과를 적는다. 되풀이해도 같은 결과라 중간에 실패하면 다음 부름이 다시 한다(#done 은 다 적은 뒤에만)
    async function publishEnd(lid, gid, all) {
        const { h, cfg, t, players } = all, { items } = await loadItems(lid, gid), c = context(cfg, t, h);
        // 고르던 중이던 학생 몫을 판에 얹는다
        for (const x of players) if (x.p.ph === 'play') {
            const v = c.rule.settle(x.p, c), f = c.rule.laneField && c.rule.laneField(x.team);
            x.p.sc += v; if (f) h[f] = num(h[f]) + v;
        }
        const board = await boardOf(lid, gid, all), lanes = board.lanes || [], hi = Math.max(...lanes);
        const review = items.map((it, i) => {
            const tried = players.filter(x => x.p.f[i] !== undefined), right = tried.filter(x => x.p.f[i] === 1).length;
            return { question: it.question, options: it.options, answer: it.answer, why: it.why, rate: tried.length ? Math.round(right / tried.length * 100) : -1 };
        }).sort((a, b) => (a.rate < 0 ? 101 : a.rate) - (b.rate < 0 ? 101 : b.rate));
        await writeBoard(lid, gid, board);
        await writeGame(lid, gid, cfg, t, { review, result: { top: board.top.slice(0, 3), lanes, win: cfg.mode === 'team' ? lanes.map((v, i) => v === hi ? i : -1).filter(i => i >= 0) : [], ok: board.ok, count: players.length, ...c.rule.result(board, c) } });
        await redis.hset(gameKey(lid, gid), { '#done': '1' });
    }

    // ===== 학생 =====
    const FIELDS = sid => ['#cfg', '#t', '#hits', '#gift', '#low', '#np', '#tn', 'p:' + sid, 'm:' + sid, 'x:' + sid, ...ALL_FIELDS];
    // 읽기 → step 계산 → 확인하고 쓰기. 그 사이 바뀌었으면 처음부터 다시. step 이 {res} 를 주면 쓰지 않고 그대로 답한다
    async function student(req, step) {
        const { lid, gid } = req.params, s = req.student;
        const { items } = await loadItems(lid, gid);
        for (let i = 0; i < TRIES; i++) {
            const h = await load(lid, gid, FIELDS(s.sid)), cfg = unpack(h['#cfg']), t = unpack(h['#t']);
            U.check(cfg && t, 503, 'game_lost', '게임 정보를 잃었어요. 선생님이 새 게임을 열어 주세요.');
            U.check(cfg.rid === s.rid, 403, 'other_room', '다른 반의 게임입니다.');
            if (i === 0 && t.st !== 'end') await lessonOpen(lid, s.rid);
            if (t.st === 'run' && now() >= t.end) { await finish(lid, gid); continue; }   // 시간이 다 됐는데 아직 안 닫힌 판
            const p = unpack(h['p:' + s.sid]);
            const c = cfg.kind ? context(cfg, t, h, { sid: s.sid, team: num(h['m:' + s.sid]) }) : { cfg, t, now: now() };
            const r = await step({ h, cfg, t, p, c, items, s });
            if (r.res) return r.res;
            p.at = now();
            const { checks, sets = {}, incr = {}, feed } = r.ops || {};
            const got = await commit(lid, gid, { checks: { '#t': h['#t'], ['p:' + s.sid]: h['p:' + s.sid], ...checks }, sets: { ...sets, ['p:' + s.sid]: pack(p) }, incr, feed });
            if (got === 0) continue;
            for (const [f, v] of Object.entries(sets)) h[f] = String(v);
            for (const [f, v] of Object.entries(incr)) h[f] = num(h[f]) + Math.round(v);
            if (got === 2) await flush(lid, gid).catch(e => console.error('[class] game flush', e && e.message));   // 판 그리기가 실패해도 학생 답은 이미 받았다
            return { ...r.out, me: meView(p, c, items, h, s.sid) };
        }
        U.fail(503, 'busy', '친구들이 한꺼번에 눌렀어요. 다시 눌러 주세요.', { retryAfter: 1 });
    }
    const playing = t => {
        U.check(t.st !== 'pause', 409, 'paused', '선생님이 잠깐 멈췄어요.');
        U.check(t.st !== 'end', 409, 'ended', '게임이 끝났어요.');
        U.check(t.st === 'run', 409, 'not_started', '아직 시작하지 않았어요.');
    };
    const asStudent = auth.student();
    const limited = wrap(async (req, res, next) => { await rate(`${req.student.rid}:${req.student.no}`, 'gameS', RATE.studentPerSec); next(); });

    // 들어오기와 이어 하기(새로 고침, 시작 신호 뒤)
    router.post('/lessons/:lid/games/:gid/join', asStudent, limited, wrap(async (req, res) => {
        const { lid, gid } = req.params;
        let nick = null;
        for (let i = 0; i < TRIES; i++) {
            let n = null;
            const out = await student(req, async x => {
                if (x.p) return { res: { me: meView(x.p, x.c, x.items, x.h, x.s.sid) } };
                U.check(x.t.st !== 'end', 409, 'ended', '게임이 끝났어요.');
                U.check(num(x.h['#np']) < LIMIT.players, 409, 'full', '자리가 다 찼어요.');
                n = x; return { res: true };
            });
            if (!n) return res.json(out);
            const { h, cfg, c, s, items } = n, ix = num(h['#np']);
            if (nick === null) { const seat = await fb.get(`class_rooms/${cfg.rid}/seats/${s.no}`); nick = U.str(seat && seat.nick, 12) || '친구'; }
            let sets = { ['p:' + s.sid]: pack(newPlayer(ix, s.no, nick, items.length, h['#gift'])), '#np': ix + 1 }, checks = { '#t': h['#t'], '#np': h['#np'], ['p:' + s.sid]: '' };
            if (cfg.kind) {   // 늦게 온 학생은 사람이 적은 편으로
                let team = 0;
                if (cfg.mode === 'team') {
                    const size = unpack(h['#tn']); team = size.indexOf(Math.min(...size)); size[team]++;
                    sets['m:' + s.sid] = team; sets['#tn'] = pack(size); checks['#tn'] = h['#tn'];
                }
                const a = c.rule.late({ ix, team }, c);
                sets = { ...sets, ...a.sets }; checks = { ...checks, ...a.checks };
            }
            if (await commit(lid, gid, { checks, sets }) === 2) await flush(lid, gid).catch(e => console.error('[class] game flush', e && e.message));
        }
        U.fail(503, 'busy', '한꺼번에 들어오고 있어요. 다시 눌러 주세요.', { retryAfter: 1 });
    }));
    // 답하기 body {turn, choice}. 같은 turn 을 다시 보내면 처음 결과를 돌려준다(무선망 끊김)
    router.post('/lessons/:lid/games/:gid/answer', asStudent, limited, wrap(async (req, res) => {
        const b = req.body || {}, turn = Number(b.turn), choice = Number(b.choice);
        res.json(await student(req, async ({ h, t, p, c, items, s }) => {
            U.check(p, 409, 'not_joined', '게임에 먼저 들어와 주세요.');
            if (p.last && p.last.k === 'answer' && p.last.turn === turn) {
                // 같은 번호의 다른 기기가 다른 답을 냈으면 결과를 남의 것으로 보이지 않고 화면을 다시 맞춘다(R4-3)
                U.check(p.last.choice === undefined || p.last.choice === choice, 409, 'stale', '화면을 다시 맞출게요.');
                return { res: { ...p.last.out, again: true, me: meView(p, c, items, h, s.sid) } };
            }
            playing(t);
            U.check(p.ph === 'q' && p.turn === turn, 409, 'stale', '화면을 다시 맞출게요.');
            U.check(c.now >= num(p.wait) - 300, 409, 'wait', '숨을 고르고 다음 문제로 가요.');
            const it = items[p.q], q = p.q, ok = choice === it.answer, incr = {};
            U.check(Number.isInteger(choice) && choice >= 0 && choice < it.options.length, 400, 'bad_choice', '보기를 골라 주세요.');
            p.turn++;
            if (ok) {
                p.ok++; p.st++; p.ms = Math.max(p.ms, p.st);
                if (p.f[q] === 0) p.re++;
                if (p.f[q] === undefined) p.f[q] = 1;
                p.ph = 'play'; p.play = { ...c.rule.win(p, c), n: 0 };
                if (c.ev === 'boss') incr['#hits'] = 1;
            } else {
                p.bad++; p.st = 0; p.wait = c.now + WAIT_MS;
                if (p.f[q] === undefined) p.f[q] = 0;
                p.w[q] = [...new Set([...(p.w[q] || []), choice])];
                p.back.push({ q, at: p.turn + Math.min(2, items.length - 1) });   // 두 문제 뒤에 다시 만난다
                nextQuestion(p, items.length, rand);
            }
            const out = { correct: ok, ...(incr['#hits'] ? { hit: true } : {}) };
            p.last = { k: 'answer', turn, choice, out };
            return { out, ops: { incr } };
        }));
    }));
    // 맞힌 뒤 고르기 body {turn, n, ...규칙마다}. n 은 이번 고르기에서 몇 번째인지(두 번 누름 막기)
    router.post('/lessons/:lid/games/:gid/act', asStudent, limited, wrap(async (req, res) => {
        const b = req.body || {}, turn = Number(b.turn), n = Number(b.n);
        res.json(await student(req, async ({ h, t, p, c, items, s }) => {
            U.check(p, 409, 'not_joined', '게임에 먼저 들어와 주세요.');
            if (p.last && p.last.k === 'act' && p.last.turn === turn && p.last.n === n) return { res: { ...p.last.out, again: true, me: meView(p, c, items, h, s.sid) } };
            playing(t);
            U.check(p.ph === 'play' && p.turn === turn && p.play.n === n, 409, 'stale', '화면을 다시 맞출게요.');
            const r = c.rule.act(p, b, c);
            if (r.done) { p.ph = 'q'; p.play = null; nextQuestion(p, items.length, rand); } else p.play.n++;
            p.last = { k: 'act', turn, n, out: r.out };
            return { out: r.out, ops: r };
        }));
    }));
    return router;
}

module.exports = { createRouter, RULES, LIMIT, MIN, LUA, FLUSH_MS, WAIT_MS, FINAL_MS, SCHEDULE, gameKey, itemsKey, gamePath, boardPath, cleanItem, nextQuestion, pack, unpack };
