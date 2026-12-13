'use strict';
// 30명 40분 heartbeat 흉내(가짜 저장소). 서버 호출 수, Firestore 쓰기와 읽기, Redis 명령을 센다.
// 실행: node scripts/sim30.js [학생수=30] [분=40] [학생당이탈=2] [학생당손들기=1]
// 끝에 같은 학교망(공인 IP 하나)에서 학생 모두가 동시에 들어오는 장면도 돈다(틀린 코드 섞음, L15). 저장소 왕복 시간은 5~15ms 로 가정한다.
// 시계는 흉내 시계라 40분이 바로 끝난다. 실제 지연은 재지 않는다(운영 시험에서 따로).
const express = require('express');
const { createFakeFb } = require('../tests/fakes/fake-fb');
const { createFakeRedis } = require('../tests/fakes/fake-redis');
const { createFakeAuth } = require('../tests/fakes/fake-auth');
const { createRouter } = require('../lib/people');

const [N = 30, MIN = 40, AWAY = 2, HANDS = 1] = process.argv.slice(2).map(Number);
const RID = 'rsimsimsimsim', LID = 'lsimsimsimsim';

// 30명 동시 입장: 실제 반 만들기와 /join 을 쓴다. 다섯에 한 명은 코드를 한 번 틀리고, 모두 처음이라 별명을 적어 다시 보낸다
async function joinBurst() {
    process.env.VERCEL = '1';   // 요청자 IP 를 x-real-ip 에서 읽게
    const { createRouter: rooms, CONSENT_VER, MAX_STUDENTS } = require('../lib/rooms');
    const { createAuth } = require('../lib/auth');
    const fb = createFakeFb(), redis = createFakeRedis(), n = Math.min(N, MAX_STUDENTS);
    const auth = createAuth({ fb, redis, google: { verify: async uid => ({ uid, name: '' }) }, now: Date.now });
    const app = express();
    app.use('/api', rooms({ fb, redis, auth, env: { CLASS_CODE_SECRET: 'sim' } }));
    const srv = app.listen(0), base = `http://127.0.0.1:${srv.address().port}/api`;
    const seen = {}, took = [];
    const post = async (path, body, h = {}) => {
        const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Real-IP': '10.0.0.1', ...h }, body: JSON.stringify(body) });
        return { status: r.status, body: await r.json() };
    };
    const T = { Authorization: 'Bearer u1' };
    await post('/teacher/consent', { ver: CONSENT_VER, agree: true, name: '시험 교사' }, T);
    const { codes } = (await post('/rooms', { name: '시험 반', seats: n }, T)).body;
    for (const k of ['get', 'set', 'eval', 'decr']) { const f = redis[k]; redis[k] = async (...a) => { await new Promise(r => setTimeout(r, 5 + Math.random() * 10)); return f(...a); }; }
    const before = redis.calls.n;
    await Promise.all(codes.map(async (c, i) => {
        const t = Date.now(), dev = { 'X-Device-Id': 'sim' + i };
        const go = async b => { const r = await post('/join', b, dev); seen[r.status] = (seen[r.status] || 0) + 1; };
        if (i % 5 === 0) await go({ code: 'ZZZZ-ZZZZ' });
        await go({ code: c.code });
        await go({ code: c.code, nick: '별' + c.no });
        took.push(Date.now() - t);
    }));
    srv.close();
    console.log(`같은 IP 에서 ${n}명 동시 입장: 들어옴 ${seen[200] || 0}, 별명 묻기 ${seen[409] || 0}, 틀린 코드 ${seen[404] || 0}, 막힘(429) ${seen[429] || 0}, 가장 늦은 학생 ${Math.max(...took)}ms, Redis 명령 ${redis.calls.n - before}번`);
    if (seen[200] !== n || seen[429]) process.exitCode = 1;
}

(async () => {
    const clock = { t: Date.UTC(2026, 11, 14, 0, 50) };
    const fb = createFakeFb(), redis = createFakeRedis();
    await fb.set(`class_lessons/${LID}`, { rid: RID, status: 'live', page: 1, closeAt: clock.t + 3 * 3600000 });
    const seats = {}; for (let no = 1; no <= N; no++) seats[no] = { ver: 1, sid: 's' + String(no).padStart(12, '0') };
    await fb.set(`class_rooms/${RID}/access/now`, { liveLid: LID, seats });   // 실제 수업 확인(assertLessonWritable)이 보는 권한 문서
    const { assertLessonWritable } = require('../lib/lessons');
    const app = express();
    app.use('/api', createRouter({ fb, redis, auth: createFakeAuth({ fb }), lessonGuard: assertLessonWritable, now: () => clock.t }));
    const srv = app.listen(0);
    const base = `http://127.0.0.1:${srv.address().port}/api/lessons/${LID}`;
    const fbBefore = fb.calls.n, rdBefore = redis.calls.n;
    const counts = { http: 0, ok: 0, limited: 0, other: 0 };
    const post = async (no, path, body) => {
        counts.http++;
        const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Test-Student': `${RID}:${no}:s${String(no).padStart(12, '0')}:1` }, body: JSON.stringify(body) });
        if (r.status === 200) counts.ok++; else if (r.status === 429) counts.limited++; else counts.other++;
    };
    // 일정 만들기: 학생마다 입장 시각을 0~30초 흩뜨리고 60초마다, 이탈과 복귀는 각각 신호 한 번(5초 묶음이 지난 뒤)
    const events = [];
    for (let no = 1; no <= N; no++) {
        const off = Math.floor(Math.random() * 30000);
        for (let t = off; t < MIN * 60000; t += 60000) events.push({ t, no, path: '/heartbeat', body: { page: 1 } });
        for (let k = 0; k < AWAY; k++) {
            const at = Math.floor(Math.random() * (MIN * 60000 - 120000));
            events.push({ t: at + 5000, no, path: '/heartbeat', body: { page: 1, hidden: true } });
            events.push({ t: at + 65000, no, path: '/heartbeat', body: { page: 1, hidden: false } });
        }
        for (let k = 0; k < HANDS; k++) {
            const at = Math.floor(Math.random() * (MIN * 60000 - 60000));
            events.push({ t: at, no, path: '/hand', body: { up: true } }, { t: at + 30000, no, path: '/hand', body: { up: false } });
        }
        events.push({ t: MIN * 60000 - 1, no, path: '/heartbeat', body: { leaving: true } });
    }
    events.sort((a, b) => a.t - b.t);
    const start = clock.t;
    for (const e of events) { clock.t = start + e.t; await post(e.no, e.path, e.body); }
    srv.close();
    const fbN = fb.calls.n - fbBefore, rdN = redis.calls.n - rdBefore;
    console.log(`학생 ${N}명, ${MIN}분, 학생당 이탈 ${AWAY}번, 손들기 ${HANDS}번`);
    console.log(`서버 호출(Vercel 함수) ${counts.http}번: 성공 ${counts.ok}, 429 ${counts.limited}, 그 밖 ${counts.other}`);
    console.log(`Firestore 호출 ${fbN}번(수업 확인 읽기 1 + people 또는 hands 쓰기 1, 요청당 2)`);
    console.log(`Redis 명령 ${rdN}번(속도 장부 EVAL, 요청당 1. 실제 auth.student 의 출입증 확인은 빠져 있음)`);
    await joinBurst();
    console.log(`교사 화면 people 구독 읽기 어림: people 쓰기 ${counts.ok - N * HANDS * 2}건 × 교사 1명 = 같은 수`);
})().catch(e => { console.error(e); process.exit(1); });
