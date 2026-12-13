'use strict';
// 퀴즈 게임: 공통 엔진(채점, 시간, 멈춤, 편 나누기, 사건, 모아 쓰기)과 두 규칙(방울배, 땅따먹기)
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { createFakeFb } = require('./fakes/fake-fb');
const { createFakeRedis } = require('./fakes/fake-redis');
const { createFakeAuth } = require('./fakes/fake-auth');
const G = require('../lib/game');
const land = require('../lib/game-land');
const { assertLessonWritable, AUTO_CLOSE_MS } = require('../lib/lessons');

const RID = 'rabcdefghijk1', RID2 = 'rzzzzzzzzzzz2', LID = 'labcdefghijk1';
const sid = no => 's' + String(no).padStart(12, '0');
const ITEMS = [
    { question: '1 더하기 1은?', options: ['1', '2', '3', '4'], answer: 1, why: '비밀풀이하나' },
    { question: '지구는 둥글다', options: ['O', 'X'], answer: 'O', why: '비밀풀이둘' },
    { question: '삼각형의 변은?', options: ['2개', '3개', '4개'], answer: 1, why: '비밀풀이셋' },
    { question: '물이 어는 온도는?', options: ['0도', '50도', '100도'], answer: 0 }
];
const T1 = { t: 'u1' }, st = (no, rid = RID) => ({ s: `${rid}:${no}:${sid(no)}:1` });

async function setup({ n = 4, rand } = {}) {
    let t = Date.UTC(2026, 11, 14);
    const clock = { now: () => t, add: ms => { t += ms; } };
    const fb = createFakeFb({ now: clock.now }), redis = createFakeRedis({ now: clock.now }), seats = {};
    for (let no = 1; no <= n; no++) { seats[no] = { ver: 1, sid: sid(no) }; fb.docs.set(`class_rooms/${RID}/seats/${no}`, { nick: '별명' + no }); }
    fb.docs.set(`class_rooms/${RID}`, { owner: 'u1' }); fb.docs.set(`class_rooms/${RID2}`, { owner: 'u2' });
    fb.docs.set('class_teachers/u1', { consentVer: require('../lib/auth').CONSENT_VER }); fb.docs.set('class_teachers/u2', { consentVer: require('../lib/auth').CONSENT_VER });
    fb.docs.set(`class_rooms/${RID}/access/now`, { liveLid: LID, seats });
    fb.docs.set(`class_lessons/${LID}`, { rid: RID, status: 'live', openedAt: t, closeAt: t + AUTO_CLOSE_MS });
    const app = express();
    app.use('/api', G.createRouter({ fb, redis, auth: createFakeAuth({ fb }), lessonGuard: assertLessonWritable, now: clock.now, ...(rand ? { rand } : {}) }));
    app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'internal' }); });
    const srv = app.listen(0), base = `http://127.0.0.1:${srv.address().port}/api/lessons/${LID}/games`, seen = [];
    const call = async (path, body, who) => {
        const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(who.t ? { 'X-Test-Teacher': who.t } : { 'X-Test-Student': who.s }) }, body: JSON.stringify(body || {}) });
        const raw = await r.text(); if (who.s) seen.push(raw);
        return { status: r.status, body: JSON.parse(raw), raw };
    };
    const c = { fb, redis, clock, call, seen, close: () => srv.close(), game: () => fb.docs.get(G.gamePath(LID)), board: () => fb.docs.get(G.boardPath(LID)) };
    c.open = async (opt = {}) => {
        const r = await call('', { items: ITEMS, title: '복습' }, T1); assert.strictEqual(r.status, 201, r.raw);
        c.gid = r.body.gid;
        for (let no = 1; no <= (opt.join ?? n); no++) assert.strictEqual((await call(`/${c.gid}/join`, {}, st(no))).status, 200);
        if (opt.start !== false) { const s = await c.ctl({ op: 'start', kind: 'boat', mode: 'solo', minutes: 6, ...opt }); assert.strictEqual(s.status, 200, s.raw); }
    };
    c.ctl = b => call(`/${c.gid}/control`, b, T1);
    c.me = async no => { clock.add(300); return (await call(`/${c.gid}/join`, {}, st(no))).body.me; };
    c.answer = async (no, right = true) => {
        clock.add(4000);
        const me = await c.me(no), it = ITEMS.find(i => i.question === me.item.question), a = typeof it.answer === 'number' ? it.answer : it.options.indexOf(it.answer);
        return call(`/${c.gid}/answer`, { turn: me.turn, choice: right ? a : (a + 1) % it.options.length }, st(no));
    };
    c.act = async (no, body) => { clock.add(1200); const me = await c.me(no); return call(`/${c.gid}/act`, { turn: me.turn, n: me.play.n, ...body }, st(no)); };
    return c;
}
const on = (name, opt, fn) => test(name, async () => { const c = await setup(opt); try { await fn(c); } finally { c.close(); } });

test('문제 검사: 보기 2~4개, 정답은 번호나 글', () => {
    assert.strictEqual(G.cleanItem({ question: 'a', options: ['x', 'y'], answer: 'y' }, 0).answer, 1);
    for (const bad of [{ options: ['x', 'y'], answer: 0 }, { question: 'a', options: ['x'], answer: 0 }, { question: 'a', options: ['x', 'y'], answer: 2 }, { question: 'a', options: ['x', 'y'], answer: 'z' }, { question: 'a', options: ['1', '2', '3', '4', '5'], answer: 0 }]) assert.throws(() => G.cleanItem(bad, 0));
});

on('반 주인 선생님만 열고, 다른 반 학생은 못 들어온다', {}, async c => {
    assert.strictEqual((await c.call('', { items: ITEMS }, { t: 'u2' })).status, 403);
    assert.strictEqual((await c.call('', { items: ITEMS.slice(0, 2) }, T1)).status, 400);
    await c.open({ start: false });
    assert.strictEqual((await c.call(`/${c.gid}/join`, {}, st(1, RID2))).status, 403);
    assert.strictEqual((await c.call(`/${c.gid}/answer`, { turn: 0, choice: 0 }, st(1))).body.error, 'not_started');
    assert.ok(!JSON.stringify(await c.me(1)).includes('더하기'), '시작 전에는 문제가 안 보인다');
    assert.strictEqual((await c.ctl({ op: 'start', kind: 'toString' })).status, 400);
});

on('정답과 풀이, 터질 크기는 끝나기 전에 어디로도 나가지 않고, 끝나면 풀이가 나온다', {}, async c => {
    await c.open();
    const r = await c.answer(1); assert.strictEqual(r.body.correct, true); await c.act(1, { do: 'puff' }); await c.answer(2, false);
    const out = c.seen.join('') + JSON.stringify(c.game()) + JSON.stringify(c.board());
    for (const w of ['비밀풀이', '"cap"', '"answer"', '"why"', '"luck"', sid(1), sid(2)]) assert.ok(!out.includes(w), w);
    await c.ctl({ op: 'end' });
    assert.strictEqual(c.game().status, 'end'); assert.strictEqual(c.game().review.length, 4);
    assert.ok(JSON.stringify(c.game().review).includes('비밀풀이하나'));
    assert.ok(!JSON.stringify([c.game(), c.board()]).includes(sid(1)));
});

on('답은 한 번만: 같은 요청을 다시 보내면 처음 결과, 동시에 눌러도 한 번만 센다', {}, async c => {
    await c.open();
    const me = await c.me(1), it = ITEMS.find(i => i.question === me.item.question), a = typeof it.answer === 'number' ? it.answer : 0;
    const both = await Promise.all([0, 1, 2].map(() => c.call(`/${c.gid}/answer`, { turn: me.turn, choice: a }, st(1))));
    assert.ok(both.every(r => r.status === 200 && r.body.correct));
    assert.strictEqual(both.filter(r => !r.body.again).length, 1);
    c.clock.add(1000); const now = await c.me(1); assert.strictEqual(now.ok, 1);
    const acts = await Promise.all([0, 1].map(() => c.call(`/${c.gid}/act`, { turn: now.turn, n: 0, do: 'float' }, st(1))));
    assert.deepStrictEqual(acts.map(r => r.status), [200, 200]); assert.strictEqual(acts.filter(r => !r.body.again).length, 1);
    assert.strictEqual((await c.call(`/${c.gid}/answer`, { turn: 99, choice: 0 }, st(1))).body.error, 'stale');
});

on('틀리면 잠깐 쉬고, 그 문제는 두 문제 뒤 다시 온다. 잃는 점수는 없다', {}, async c => {
    await c.open();
    const first = (await c.me(1)).item.question, r = await c.answer(1, false);
    assert.strictEqual(r.body.correct, false); assert.ok(r.body.me.item.wait > 2000); assert.strictEqual(r.body.me.score, 0);
    assert.strictEqual((await c.call(`/${c.gid}/answer`, { turn: 1, choice: 0 }, st(1))).body.error, 'wait');
    const seen = [];
    for (let i = 0; i < 2; i++) { await c.answer(1); const q = (await c.act(1, { do: 'float' })).body.me.item; seen.push(q); }
    const back = seen.find(q => q.question === first); assert.ok(back && back.again, '다시 만남');
    if (back.options.length > 2) assert.strictEqual(back.off.length, 1);
});

on('방울: 안 터지면 커지고 띄우면 그만큼, 왕방울은 모두에게 선물', { rand: () => .99 }, async c => {
    await c.open(); await c.answer(1);
    for (let i = 0; i < 5; i++) assert.ok((await c.act(1, { do: 'puff' })).body.puff);
    assert.strictEqual((await c.act(1, { do: 'puff' })).body.error, 'max');
    const r = await c.act(1, { do: 'float' }); assert.strictEqual(r.body.gain, 120); assert.strictEqual(r.body.king, true);
    assert.strictEqual(r.body.me.score, 125); assert.strictEqual((await c.me(2)).score, 5);
});
on('방울: 터져도 물방울 점수는 받고 가진 점수는 그대로', { rand: () => .001 }, async c => {
    await c.open(); await c.answer(1);
    let r; do { r = await c.act(1, { do: 'puff' }); } while (r.body.puff);
    assert.ok(r.body.pop); assert.strictEqual(r.body.me.score, 5); assert.ok(r.body.me.item);
});

on('멈춤, 계속, 1분 더, 시간 끝', {}, async c => {
    await c.open(); const end0 = c.game().endAt;
    await c.ctl({ op: 'pause' }); c.clock.add(50000);
    const me = await c.me(1); assert.strictEqual(me.status, 'pause');
    assert.strictEqual((await c.call(`/${c.gid}/answer`, { turn: 0, choice: 0 }, st(1))).body.error, 'paused');
    await c.ctl({ op: 'resume' }); assert.ok(c.game().endAt >= end0 + 50000);
    const e1 = c.game().endAt; await c.ctl({ op: 'add' }); assert.strictEqual(c.game().endAt, e1 + 60000);
    await c.answer(1);   // 불던 중에 끝나면 그대로 쳐 준다
    c.clock.add(500000);
    const last = await c.me(1);   // 선생님 화면이 없어도 학생 요청이 판을 닫는다
    assert.strictEqual(last.status, 'end'); assert.ok(last.score >= 10); assert.ok(last.medal.name); assert.strictEqual(c.game().status, 'end');
    assert.strictEqual(c.game().result.top[0].sc, last.score);
    assert.strictEqual((await c.call(`/${c.gid}/act`, { turn: 1, n: 0, do: 'float' }, st(1))).body.error, 'ended');
    const again = await c.call('', { from: c.gid }, T1); assert.strictEqual(again.status, 201);
});

for (const kind of ['boat', 'land']) on(`팀전 ${kind}: 고르게 나누고 늦게 온 학생은 적은 편, 순위표에 사람 이름 없음`, { n: 11 }, async c => {
    await c.open({ join: 10, kind, mode: 'team', teams: 4 });
    const size = [0, 0, 0, 0]; for (let no = 1; no <= 11; no++) size[(await c.me(no)).team]++;
    assert.deepStrictEqual(size.sort(), [2, 3, 3, 3]);
    await c.answer(1); await c.act(1, kind === 'boat' ? { do: 'float' } : { pick: 'grow' });
    c.clock.add(2000); await c.call(`/${c.gid}/tick`, {}, T1);
    assert.strictEqual(c.board().lanes.length, 4); assert.deepStrictEqual(c.board().top, []);
});

on('땅따먹기 팀전: 넓히기는 꼭 한 칸, 되찾기는 상대 땅이 줄고 우리 땅이 는다', { n: 4, rand: (() => { let i = 0; return () => [.1, .45, .3, .55, .2][i++ % 5]; })() }, async c => {
    await c.open({ kind: 'land', mode: 'team', teams: 2 });
    const me = await c.me(1), count = () => land.sums(land.parse(c.redis.data.get(G.gameKey(LID, c.gid)).v.get('#map')), 2), before = count();
    await c.answer(1); const g = await c.act(1, { pick: 'grow' }); assert.strictEqual(g.body.got.length, 1);
    assert.strictEqual(count()[me.team], before[me.team] + 1);
    await c.answer(1); const b2 = count(), t = await c.act(1, { pick: 'take' }), a2 = count(), foe = 1 - me.team;
    assert.ok(t.body.foe === foe); assert.strictEqual(a2[foe], b2[foe] - 1); assert.strictEqual(a2[me.team], b2[me.team] + 1);
    await c.answer(1); assert.strictEqual((await c.act(1, { pick: 'star' })).status, 400);
});
on('땅따먹기 개인전: 남의 땅은 뺏지 못하고, 허탕 다음은 꼭 성공', { rand: () => .2 }, async c => {
    await c.open({ kind: 'land', mode: 'solo' });
    await c.answer(1); assert.strictEqual((await c.act(1, { pick: 'take' })).status, 400);
    const miss = await c.act(1, { pick: 'mystery' }); assert.strictEqual(miss.body.miss, true); assert.strictEqual(miss.body.me.score, 1);
    await c.answer(1); assert.strictEqual((await c.me(1)).play.sure, true);
    const hit = await c.act(1, { pick: 'mystery' }); assert.ok(hit.body.got.length >= 1);
});
test('땅 넓히기: 빈 땅이 없으면 성을 쌓고, 다 쌓으면 멈춘다', () => {
    const m = [['0', 1], ['~', 0], ['1', 1]], opt = { W: 3, H: 1, cap: 2, rand: Math.random };
    assert.deepStrictEqual(land.grow(m, '0', 3, opt), [0]); assert.deepStrictEqual(m[0], ['0', 2]);
    assert.deepStrictEqual(land.parse(land.join(m)), m);
    for (const i of [0, 7, 12]) for (const j of land.around(i, 5, 5)) assert.ok(land.around(j, 5, 5).includes(i), '이웃은 서로 이웃');
});
on('한꺼번에 눌러도 지도 변화를 잃지 않는다', { n: 12 }, async c => {
    await c.open({ kind: 'land', mode: 'team', teams: 3 });
    const sum = () => land.sums(land.parse(c.redis.data.get(G.gameKey(LID, c.gid)).v.get('#map')), 3).reduce((a, b) => a + b), s0 = sum(), ready = [];
    for (let no = 1; no <= 12; no++) { const r = await c.answer(no); ready.push(r.body.me); }
    const rs = await Promise.all(ready.map((me, i) => c.call(`/${c.gid}/act`, { turn: me.turn, n: 0, pick: 'grow' }, st(i + 1))));
    const ok = rs.filter(r => r.status === 200); assert.ok(ok.length >= 8, `${ok.length}명 성공`); assert.ok(rs.every(r => [200, 503].includes(r.status)));
    assert.strictEqual(sum(), s0 + ok.reduce((n, r) => n + r.body.gain, 0));
});

on('사건 시간표: 먹구름을 다 같이 물리치면 모두 선물, 마지막 1분은 두 배', {}, async c => {
    await c.open(); const tick = async ms => { c.clock.add(ms); await c.call(`/${c.gid}/tick`, {}, T1); };
    await tick(66000); assert.ok(['double', 'safe'].includes(c.game().ev.k));
    await tick(26000); assert.strictEqual(c.game().ev, null); assert.strictEqual(c.game().past.k, 'over');
    for (let no = 1; no <= 4; no++) { await c.answer(no); await c.act(no, { do: 'float' }); }
    await tick(30000); const ev = c.game().ev; assert.strictEqual(ev.k, 'boss'); assert.strictEqual(ev.need, 6);
    const before = await c.me(2);
    let hits = 0; for (let k = 0; hits < 6 && k < 8; k++) { const no = k % 4 + 1, r = await c.answer(no); if (r.body.hit) hits++; c.clock.add(-5000); await c.act(no, { do: 'float' }); }
    assert.strictEqual(hits, 6); await tick(7000); assert.strictEqual(c.game().past.k, 'bossWin');
    assert.ok((await c.me(2)).score >= before.score + 20);
    while (c.game().endAt - c.clock.now() > 60000) await tick(5000);
    await tick(2000); assert.strictEqual(c.game().ev.k, 'final');
    await c.answer(3); assert.ok((await c.me(3)).play.now >= 20);
});

on('모아 쓰기: 학생이 많이 눌러도 큰 화면 문서는 1.5초에 한 번, 판 문서는 사건 때만', { n: 10 }, async c => {
    await c.open(); let board = 0, game = 0; const t0 = c.clock.now();
    c.fb.hooks.beforeWrite = async (op, [p]) => { if (p.endsWith('/board')) board++; if (p.endsWith('/game')) game++; };
    for (let k = 0; k < 3; k++) for (let no = 1; no <= 10; no++) {
        const me = (await c.call(`/${c.gid}/join`, {}, st(no))).body.me;
        if (me.item) await c.call(`/${c.gid}/answer`, { turn: me.turn, choice: 0 }, st(no)); else await c.call(`/${c.gid}/act`, { turn: me.turn, n: 0, do: 'float' }, st(no));
        c.clock.add(400);
    }
    assert.ok(board <= Math.ceil((c.clock.now() - t0) / G.FLUSH_MS) + 1, `${board}번`); assert.ok(board >= 4); assert.strictEqual(game, 0);
    assert.ok(c.board().top.length <= 5);
});

on('수업이 닫히면 답을 받지 않고, Redis 키는 정리 목록에 오른다', {}, async c => {
    await c.open(); c.fb.docs.set(`class_lessons/${LID}`, { ...c.fb.docs.get(`class_lessons/${LID}`), status: 'ended' }); c.clock.add(6000);
    assert.strictEqual((await c.call(`/${c.gid}/answer`, { turn: 0, choice: 0 }, st(1))).status, 409);
    const reg = await c.redis.hgetall(`class:lessonkeys:${LID}`);
    assert.deepStrictEqual(Object.keys(reg).sort(), [G.gameKey(LID, c.gid), G.itemsKey(LID, c.gid)]);
});

// ---- 감사 2회차 고침(AUD-7446e64a): B-M1, C-L1, F2-2 ----
on('B-M1 땅따먹기 개인전: 판 문서와 최근 소식에 별명과 땅 자리의 연결이 없다', { n: 4 }, async c => {
    await c.open({ kind: 'land', mode: 'solo' });
    for (let no = 1; no <= 4; no++) { await c.answer(no); await c.act(no, { pick: 'grow' }); }
    c.clock.add(2000); await c.call(`/${c.gid}/tick`, {}, T1);
    const b = c.board();
    assert.strictEqual(b.names, undefined, '땅 주인 별명 목록이 없다');
    assert.ok(b.recent.length >= 1);
    for (const f of b.recent) { assert.strictEqual(f.at, undefined, '소식에 땅 자리가 없다'); assert.strictEqual(f.ix, undefined, '소식에 땅 주인 번호가 없다'); }
    for (const t of b.top) assert.strictEqual(t.ix, undefined, '순위표에 땅 주인 번호가 없다');
    assert.ok((await c.me(1)).world.own >= 0, '학생은 자기 땅을 안다');
});
on('B-M1 팀전은 팀 이름과 자리를 그대로 쓴다', { n: 4 }, async c => {
    await c.open({ kind: 'land', mode: 'team', teams: 2 });
    await c.answer(1); await c.act(1, { pick: 'grow' }); c.clock.add(2000); await c.call(`/${c.gid}/tick`, {}, T1);
    assert.ok(c.board().recent.some(f => Array.isArray(f.at) && f.t >= 0));
});

on('C-L1 두 기기에서 판을 동시에 열어도 판 문서는 한 판만 따르고, 밀려난 판은 시작하지 못한다', {}, async c => {
    const two = await Promise.all([c.call('', { items: ITEMS }, T1), c.call('', { items: ITEMS }, T1)]);
    const ok = two.filter(r => r.status === 201), doc = c.game();
    assert.ok(ok.length >= 1); assert.ok(ok.some(r => r.body.gid === doc.gid));
    for (let no = 1; no <= 4; no++) for (const r of ok) await c.call(`/${r.body.gid}/join`, {}, st(no));
    const old = ok.find(r => r.body.gid !== doc.gid);
    if (old) {
        const s = await c.call(`/${old.body.gid}/control`, { op: 'start', kind: 'boat', mode: 'solo', minutes: 3 }, T1);
        assert.strictEqual(s.status, 409); assert.strictEqual(s.body.error, 'game_replaced');
        assert.strictEqual(c.game().gid, doc.gid); assert.strictEqual(c.game().status, 'ready', '판 문서에 다른 판 상태가 섞이지 않는다');
        assert.strictEqual(c.board().gid, doc.gid, '판 그림도 지금 판 것');
    }
    const s = await c.call(`/${doc.gid}/control`, { op: 'start', kind: 'boat', mode: 'solo', minutes: 3 }, T1);
    assert.strictEqual(s.status, 200); assert.strictEqual(c.game().status, 'run');
    assert.strictEqual((await c.call(`/${doc.gid}/join`, {}, st(1))).body.me.status, 'run', '학생이 대기에 갇히지 않는다');
});
on('C-L1 옛 판의 늦은 쓰기는 새 판 문서를 덮지 않는다', {}, async c => {
    await c.open(); const first = c.gid;
    await c.ctl({ op: 'end' });
    const r = await c.call('', { items: ITEMS }, T1); assert.strictEqual(r.status, 201);
    c.gid = first; await c.ctl({ op: 'end' });   // 옛 창에서 끝내기를 또 누름
    c.clock.add(3000); await c.call(`/${first}/tick`, {}, T1);
    assert.strictEqual(c.game().gid, r.body.gid); assert.strictEqual(c.game().status, 'ready'); assert.strictEqual(c.board().gid, r.body.gid);
});

test('F2-2 학생 화면 다시 묻기: 3초에서 두 배씩 30초까지, 판을 잃었거나 자리가 다 찼으면 멈춘다', async () => {
    const m = await import('../public/game-play.js');
    assert.deepStrictEqual([0, 1, 2, 3, 4, 5, 9].map(m.retryWait), [3000, 6000, 12000, 24000, 30000, 30000, 30000]);
    for (const code of ['game_lost', 'full']) assert.strictEqual(m.giveUp({ status: code === 'full' ? 409 : 503, code }), true);
    for (const e of [{ status: 503, code: 'redis_down' }, { status: 0, code: 'network' }, { status: 503, code: 'busy' }, { status: 500 }]) assert.strictEqual(m.giveUp(e), false);
    assert.strictEqual(m.giveUp({ status: 401, code: 'pass_revoked' }), true);
});

// ---- 작은 반: 위 다섯이 곧 반 전체가 되어 꼴찌와 0점이 TV 에 드러나지 않게(갈래 E) ----
on('순위표는 뒤쪽 두 명을 늘 뺀다: 네 명 반이면 두 명, 시상대도 같다', { n: 4 }, async c => {
    await c.open({ kind: 'land', mode: 'solo' });
    for (let no = 1; no <= 4; no++) for (let k = 0; k < (no === 4 ? 1 : 2); k++) { await c.answer(no); await c.act(no, { pick: 'grow' }); }
    c.clock.add(2000); await c.call(`/${c.gid}/tick`, {}, T1);
    assert.strictEqual(c.board().top.length, 2); assert.ok(!c.board().top.some(t => t.nick === '별명4'), '꼴찌가 순위표에 없다');
    await c.ctl({ op: 'end' }); assert.ok(c.game().result.top.length <= 2);
});
on('한 문제도 못 맞힌 학생은 시작 땅 점수가 있어도 순위표에 없다', { n: 4 }, async c => {
    await c.open({ kind: 'land', mode: 'solo' });
    c.clock.add(2000); await c.call(`/${c.gid}/tick`, {}, T1);
    assert.deepStrictEqual(c.board().top, []);
});

test('R4-3: 빈 땅이 다 찬 뒤 땅이 없는 학생도 넓히기로 한 칸을 얻는다(가장 땅이 많은 주인에게서, 한 칸뿐인 주인은 건드리지 않음)', () => {
    const m = [['a', 2], ['a', 1], ['a', 3], ['b', 1], ['~', 0]];
    const got = land.grow(m, 'c', 1, { W: 5, H: 1, cap: 3, rand: () => 0 });
    assert.deepStrictEqual(got, [1]);
    assert.deepStrictEqual(m.map(x => x[0]).join(''), 'acab~');
    assert.deepStrictEqual(land.grow([['a', 1], ['b', 1]], 'c', 1, { W: 2, H: 1, cap: 3, rand: () => 0 }), [], '모두 한 칸뿐이면 뺏지 않는다');
});
on('판 그리기 쓰기가 실패해도 오류 기록에 학생 식별자와 별명이 남지 않는다(R4-06)', {}, async c => {
    await c.open();
    const hset = c.redis.hset.bind(c.redis), old = console.error, out = [];
    c.redis.hset = async (k, v) => { if (v && v['#low']) throw new Error(`ERR oom, command was: ["hset","${k}","#low",${JSON.stringify(v['#low'])}]`); return hset(k, v); };
    console.error = (...a) => out.push(a.map(String).join(' '));
    try { for (let i = 0; i < 3; i++) assert.strictEqual((await c.answer(1 + (i % 4))).status, 200); }
    finally { console.error = old; c.redis.hset = hset; }
    const s = out.join('\n');
    assert.ok(/game flush/.test(s), '판 그리기 실패가 기록됐어야 한다: ' + s);
    assert.ok(!/별명\d|s0000000000\d|command was/.test(s), s);
});
