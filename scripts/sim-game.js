'use strict';
// 퀴즈 게임 한 판 흉내(가짜 저장소, 흉내 시계). 저장소 쓰기와 읽기, 점수 흐름을 센다. GAME.md 의 비용 어림이 여기서 나온다.
// 실행: node scripts/sim-game.js [학생수=30] [분=8] [boat|land|all]
const express = require('express');
const { createFakeFb } = require('../tests/fakes/fake-fb');
const { createFakeRedis } = require('../tests/fakes/fake-redis');
const { createFakeAuth } = require('../tests/fakes/fake-auth');
const G = require('../lib/game');
const { assertLessonWritable } = require('../lib/lessons');

const N = Number(process.argv[2]) || 30, MINUTES = Number(process.argv[3]) || 8, KIND = process.argv[4] || 'all';
const RID = 'rsimsimsimsim', LID = 'lsimsimsimsim', sid = no => 's' + String(no).padStart(12, '0');
const ITEMS = Array.from({ length: 15 }, (_, i) => ({ question: `문제 ${i + 1}`, options: ['가', '나', '다', '라'], answer: i % 4 }));

async function run(kind, mode, teams) {
    const clock = { t: Date.UTC(2026, 11, 14, 0, 50) }, now = () => clock.t;
    const fb = createFakeFb({ now }), redis = createFakeRedis({ now });
    const seats = {};
    for (let no = 1; no <= N; no++) { seats[no] = { ver: 1, sid: sid(no) }; await fb.set(`class_rooms/${RID}/seats/${no}`, { nick: '학생' + no }); }
    await fb.set(`class_rooms/${RID}`, { owner: 'u1' }); await fb.set('class_teachers/u1', { consentVer: require('../lib/auth').CONSENT_VER });
    await fb.set(`class_lessons/${LID}`, { rid: RID, status: 'live', closeAt: clock.t + 3 * 3600000 });
    await fb.set(`class_rooms/${RID}/access/now`, { liveLid: LID, seats });
    const app = express(); app.use('/api', G.createRouter({ fb, redis, auth: createFakeAuth({ fb }), lessonGuard: assertLessonWritable, now }));
    const srv = app.listen(0), base = `http://127.0.0.1:${srv.address().port}/api/lessons/${LID}/games`;
    const w = { game: 0, board: 0 }; let reads = 0, http = 0;
    fb.hooks.beforeOp = async (op, p) => { if (op === 'get') reads++; else if (p.endsWith('/quiz/game')) w.game++; else if (p.endsWith('/quiz/board')) w.board++; };
    const call = async (path, body, no) => {
        http++;
        const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(no ? { 'X-Test-Student': `${RID}:${no}:${sid(no)}:1` } : { 'X-Test-Teacher': 'u1' }) }, body: JSON.stringify(body || {}) });
        return { status: r.status, body: await r.json() };
    };
    const rd0 = redis.calls.n;
    const { gid } = (await call('', { items: ITEMS })).body;
    for (let no = 1; no <= N; no++) { await call(`/${gid}/join`, {}, no); clock.t += 300; }
    const st = await call(`/${gid}/control`, { op: 'start', kind, mode, teams, minutes: MINUTES });
    if (st.status !== 200) throw new Error(JSON.stringify(st.body));
    const t0 = clock.t, skill = no => .45 + .5 * (no - 1) / Math.max(1, N - 1), pace = no => 12000 - 6000 * (no - 1) / Math.max(1, N - 1);
    const s = []; for (let no = 1; no <= N; no++) { const r = await call(`/${gid}/join`, {}, no); s.push({ no, me: r.body.me, at: clock.t + pace(no) * Math.random() }); }
    const evs = {}; let lastEv = null, tick = clock.t + 3000;
    const trail = [];
    for (;;) {
        s.sort((a, b) => a.at - b.at);
        const x = s[0];
        if (tick < x.at) { clock.t = Math.max(clock.t, tick); tick += 3000; if (now() - fb.docs.get(G.boardPath(LID)).at >= 2500) await call(`/${gid}/tick`); }
        else {
            clock.t = Math.max(clock.t, x.at);
            let r;
            if (x.me.play) {
                const body = { turn: x.me.turn, n: x.me.play.n };
                if (kind === 'boat') body.do = x.me.play.lv < 3 + (x.no % 3) ? 'puff' : 'float'; else body.pick = ['grow', 'mystery', mode === 'team' ? 'take' : 'star'][x.me.turn % 3];
                r = await call(`/${gid}/act`, body, x.no);
                x.at = clock.t + (r.body.me?.play ? 1300 : pace(x.no) + 1500);
            } else {
                const it = ITEMS.find(i => i.question === x.me.item.question);
                r = await call(`/${gid}/answer`, { turn: x.me.turn, choice: Math.random() < skill(x.no) ? it.answer : (it.answer + 1) % 4 }, x.no);
                x.at = clock.t + (r.body.correct ? 2200 : 4000 + pace(x.no));
            }
            if (r.body.me) x.me = r.body.me; else { const j = await call(`/${gid}/join`, {}, x.no); if (j.body.me) x.me = j.body.me; }
        }
        const g = fb.docs.get(G.gamePath(LID)), b = fb.docs.get(G.boardPath(LID));
        if (g.ev?.id !== lastEv) { lastEv = g.ev?.id; if (g.ev) evs[g.ev.k] = (evs[g.ev.k] || 0) + 1; }
        if (g.past?.k === 'bossWin') evs['win' + g.past.id] = 1;
        if (Math.floor((clock.t - t0) / 60000) > trail.length - 1) trail.push(kind === 'boat' ? b.lanes.join('/') : mode === 'team' ? b.lanes.join('/') : 'top' + b.top.map(x => x.sc));
        if (g.status === 'end') {
            for (const x of s) { const j = await call(`/${gid}/join`, {}, x.no); x.me = j.body.me; }
            const sc = s.sort((a, b) => a.no - b.no).map(x => x.me.score), ok = s.reduce((n, x) => n + x.me.ok, 0);
            const listen = w.game * (N + 1) + w.board;
            console.log(`\n== ${kind} ${mode} ${teams || ''} 학생 ${N}명 ${MINUTES}분`);
            console.log(`서버 호출 ${http}, Firestore 쓰기 ${w.game + w.board}(판 상태 ${w.game}, 큰 화면 ${w.board}), 서버 읽기 ${reads} + 출입 확인 약 ${http}, 구독 읽기 ${listen}, 읽기 합 ${reads + http + listen}, Redis ${redis.calls.n - rd0} + 출입증 확인 약 ${2 * http}`);
            console.log('맞힌 수', ok, '한 명 평균', (ok / N).toFixed(1), '사건', JSON.stringify(evs)); console.log('분마다', trail.join('  |  '), ' 끝', g.result.lanes.join('/'), g.result.empty ?? '');
            console.log('점수(느린 학생부터)', sc.join(' ')); console.log('상', s.map(x => x.me.medal.name).reduce((m, k) => (m[k] = (m[k] || 0) + 1, m), {}));
            srv.close(); return;
        }
    }
}
(async () => { for (const k of KIND === 'all' ? ['boat', 'land'] : [KIND]) { await run(k, 'solo', 0); await run(k, 'team', 3); } })().catch(e => { console.error(e); process.exit(1); });
