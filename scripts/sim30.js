'use strict';
// 30명 40분 heartbeat 흉내(가짜 저장소). 서버 호출 수, Firestore 쓰기와 읽기, Redis 명령을 센다.
// 실행: node scripts/sim30.js [학생수=30] [분=40] [학생당이탈=2] [학생당손들기=1]
// 시계는 흉내 시계라 40분이 바로 끝난다. 실제 지연은 재지 않는다(운영 시험에서 따로).
const express = require('express');
const { createFakeFb } = require('../tests/fakes/fake-fb');
const { createFakeRedis } = require('../tests/fakes/fake-redis');
const { createFakeAuth } = require('../tests/fakes/fake-auth');
const { createRouter } = require('../lib/people');

const [N = 30, MIN = 40, AWAY = 2, HANDS = 1] = process.argv.slice(2).map(Number);
const RID = 'rsimsimsimsim', LID = 'lsimsimsimsim';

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
    console.log(`교사 화면 people 구독 읽기 어림: people 쓰기 ${counts.ok - N * HANDS * 2}건 × 교사 1명 = 같은 수`);
})().catch(e => { console.error(e); process.exit(1); });
