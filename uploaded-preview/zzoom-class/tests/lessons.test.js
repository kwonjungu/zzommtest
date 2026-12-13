'use strict';
// 작업 줄 C: 수업 열기, 상태, 닫기, 3시간 자동 닫기, 수업 토큰, assertLessonWritable
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { createFakeFb } = require('./fakes/fake-fb');
const { createFakeRedis } = require('./fakes/fake-redis');
const { createFakeAuth } = require('./fakes/fake-auth');
const { K } = require('../lib/shared/redis');
const { withTeacherLock, withdrawTeacher, teacherLockKey } = require('../lib/rooms');
const { createRouter, assertLessonWritable, AUTO_CLOSE_MS } = require('../lib/lessons');

const RID = 'rabcdefghijk1', RID2 = 'rzzzzzzzzzzz2';
const SID3 = 'sabcdefghij03', SID4 = 'sabcdefghij04';

async function setup() {
    let t = Date.UTC(2026, 11, 14, 0, 0, 0);
    const clock = { now: () => t, add: ms => { t += ms; } };
    const fb = createFakeFb({ now: clock.now }), redis = createFakeRedis();
    fb.docs.set(`class_rooms/${RID}`, { name: '6-1', owner: 'u1', seats: 30, settings: { personalDevices: false } });
    fb.docs.set(`class_rooms/${RID}/access/now`, { liveLid: '', seats: { 3: { ver: 1, sid: SID3 }, 4: { ver: 2, sid: SID4 } } });
    fb.docs.set(`class_rooms/${RID2}`, { name: '6-2', owner: 'u2', seats: 30 });
    fb.docs.set(`class_rooms/${RID2}/access/now`, { liveLid: '', seats: {} });
    const { CONSENT_VER } = require('../lib/rooms');
    fb.docs.set('class_teachers/u1', { name: '선생님', consentVer: CONSENT_VER, consentAt: t });
    fb.docs.set('class_teachers/u2', { name: '옆반', consentVer: CONSENT_VER, consentAt: t });
    const app = express();
    app.use('/api', createRouter({ fb, redis, auth: createFakeAuth({ fb }), now: clock.now }));
    const srv = app.listen(0);
    const base = `http://127.0.0.1:${srv.address().port}/api`;
    const call = async (method, path, { teacher, student, body } = {}) => {
        const h = { 'Content-Type': 'application/json' };
        if (teacher) h['X-Test-Teacher'] = teacher;
        if (student) h['X-Test-Student'] = student;
        const r = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
    };
    return { fb, redis, clock, call, close: () => srv.close() };
}

test('수업 열기: live, closeAt=열기+3시간, 권한 문서 liveLid 만 바뀜(좌석은 그대로)', async () => {
    const s = await setup();
    try {
        const r = await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1', body: { mode: 'mine' } });
        assert.strictEqual(r.status, 201);
        const lid = r.body.lid;
        const l = s.fb.docs.get(`class_lessons/${lid}`);
        assert.strictEqual(l.status, 'live'); assert.strictEqual(l.mode, 'mine'); assert.strictEqual(l.rid, RID);
        assert.strictEqual(l.closeAt - l.openedAt, AUTO_CLOSE_MS);
        const a = s.fb.docs.get(`class_rooms/${RID}/access/now`);
        assert.strictEqual(a.liveLid, lid);
        assert.deepStrictEqual(a.seats['3'], { ver: 1, sid: SID3 });
    } finally { s.close(); }
});

test('purge 가 UID 잠금을 먼저 얻으면 대기 중인 열기는 거절되고 orphan 을 만들지 않는다', async () => {
    const s = await setup();
    let unlock;
    try {
        const held = withTeacherLock(s.redis, 'u1', async () => new Promise(resolve => { unlock = resolve; }), { waitMs: 1000 });
        while (!unlock) await new Promise(resolve => setImmediate(resolve));

        const key = teacherLockKey('u1');
        const originalSet = s.redis.set.bind(s.redis);
        let attempted;
        const waiting = new Promise(resolve => { attempted = resolve; });
        s.redis.set = async (k, ...args) => { if (k === key) attempted(); return originalSet(k, ...args); };
        const opening = s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' });
        await waiting;
        // 잠금을 쥔 purge 가 먼저 반과 권한 문서를 제거한 상황을 재현한다.
        await s.fb.update(`class_rooms/${RID}`, { owner: '', status: 'deleting' });
        await s.fb.delete(`class_rooms/${RID}/access/now`);
        await s.fb.delete(`class_rooms/${RID}`);
        unlock();

        const r = await opening;
        await held;
        assert.notStrictEqual(r.status, 201);
        assert.strictEqual(s.fb.docs.has(`class_rooms/${RID}/access/now`), false);
        assert.strictEqual(s.fb.docs.has(`class_rooms/${RID}`), false);
        assert.deepStrictEqual([...s.fb.docs.keys()].filter(p => p.startsWith('class_lessons/')), []);
    } finally { if (unlock) unlock(); s.close(); }
});

test('열기가 UID 잠금을 먼저 얻으면 purge 대기 후 새 수업을 대기열에 넣는다', async () => {
    const s = await setup();
    let releaseWrite, reachedWrite;
    const atWrite = new Promise(resolve => { reachedWrite = resolve; });
    const allowWrite = new Promise(resolve => { releaseWrite = resolve; });
    try {
        s.fb.hooks.beforeWrite = async (op, paths) => {
            if (op === 'tx' && paths.some(p => p.startsWith('class_lessons/'))) {
                s.fb.hooks.beforeWrite = null;
                reachedWrite();
                await allowWrite;
            }
        };
        const opening = s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' });
        await atWrite;

        const key = teacherLockKey('u1');
        const originalSet = s.redis.set.bind(s.redis);
        let attempted;
        const waiting = new Promise(resolve => { attempted = resolve; });
        s.redis.set = async (k, ...args) => { if (k === key) attempted(); return originalSet(k, ...args); };
        const purging = withdrawTeacher({ fb: s.fb, redis: s.redis, now: s.clock.now }, 'u1', { waitMs: 1000 });
        await waiting; // purge 의 잠금 획득 시도가 확인된 뒤 수업 쓰기를 진행한다.
        releaseWrite();

        const opened = await opening;
        assert.strictEqual(opened.status, 201);
        const result = await purging;
        assert.strictEqual(result.rooms, 1);
        const queue = await s.redis.hgetall(K.purge);
        assert.ok(queue && queue[opened.body.lid], '새 수업이 purge 대기열에 있어야 합니다.');
        assert.ok(queue && queue[RID], '반도 purge 대기열에 있어야 합니다.');
    } finally { releaseWrite(); s.close(); }
});

test('반당 진행 수업 하나: 두 번째 열기는 409 와 기존 lid', async () => {
    const s = await setup();
    try {
        const a = await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' });
        const b = await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' });
        assert.strictEqual(b.status, 409); assert.strictEqual(b.body.error, 'lesson_live'); assert.strictEqual(b.body.lid, a.body.lid);
    } finally { s.close(); }
});

test('남의 반에서 열기, 상태, 닫기는 403', async () => {
    const s = await setup();
    try {
        assert.strictEqual((await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u2' })).status, 403);
        const lid = (await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' })).body.lid;
        assert.strictEqual((await s.call('POST', `/lessons/${lid}/state`, { teacher: 'u2', body: { page: 1 } })).status, 403);
        assert.strictEqual((await s.call('POST', `/lessons/${lid}/close`, { teacher: 'u2' })).status, 403);
        assert.strictEqual((await s.call('POST', `/rooms/${RID}/lessons`, {})).status, 401);
    } finally { s.close(); }
});

test('상태 바꾸기: 쪽, 잠금, 주목, 방식, 띄운 학생. 잘못된 값은 400', async () => {
    const s = await setup();
    try {
        const lid = (await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' })).body.lid;
        const r = await s.call('POST', `/lessons/${lid}/state`, { teacher: 'u1', body: { page: 3, locks: { draw: true }, attention: true, mode: 'mine', shownSid: SID3 } });
        assert.strictEqual(r.status, 200);
        const l = s.fb.docs.get(`class_lessons/${lid}`);
        assert.strictEqual(l.page, 3); assert.deepStrictEqual(l.locks, { draw: true, chat: false });
        assert.strictEqual(l.attention, true); assert.strictEqual(l.mode, 'mine'); assert.strictEqual(l.shownSid, SID3);
        for (const body of [{ page: 0 }, { page: -1 }, { page: 1.5 }, { page: 201 }, { locks: { draw: 'yes' } }, { mode: 'x' }, { shownSid: 'bad' }, { attention: 1 }, {}]) {
            assert.strictEqual((await s.call('POST', `/lessons/${lid}/state`, { teacher: 'u1', body })).status, 400, JSON.stringify(body));
        }
    } finally { s.close(); }
});

test('닫기: ended, liveLid 비움, 다시 닫아도 성공, 닫힌 뒤 상태 바꾸기는 409, 새 수업 열 수 있음', async () => {
    const s = await setup();
    try {
        const lid = (await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' })).body.lid;
        assert.strictEqual((await s.call('POST', `/lessons/${lid}/close`, { teacher: 'u1' })).status, 200);
        assert.strictEqual(s.fb.docs.get(`class_lessons/${lid}`).status, 'ended');
        assert.strictEqual(s.fb.docs.get(`class_rooms/${RID}/access/now`).liveLid, '');
        assert.strictEqual((await s.call('POST', `/lessons/${lid}/close`, { teacher: 'u1' })).status, 200);
        const st = await s.call('POST', `/lessons/${lid}/state`, { teacher: 'u1', body: { page: 1 } });
        assert.strictEqual(st.status, 409); assert.strictEqual(st.body.error, 'lesson_closed');
        await assert.rejects(assertLessonWritable(s.fb, lid, RID, s.clock.now()), e => e.code === 'lesson_closed');
        assert.strictEqual((await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' })).status, 201);
    } finally { s.close(); }
});

test('3시간 자동 닫기: 직전까지는 쓸 수 있고, 지나면 assertLessonWritable 가 ended 로 바꾸고 거절', async () => {
    const s = await setup();
    try {
        const lid = (await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' })).body.lid;
        s.clock.add(AUTO_CLOSE_MS - 1000);
        const l = await assertLessonWritable(s.fb, lid, RID, s.clock.now());
        assert.strictEqual(l.status, 'live');
        s.clock.add(1000);
        await assert.rejects(assertLessonWritable(s.fb, lid, RID, s.clock.now()), e => e.status === 409 && e.code === 'lesson_closed');
        assert.strictEqual(s.fb.docs.get(`class_lessons/${lid}`).status, 'ended');
        assert.strictEqual(s.fb.docs.get(`class_lessons/${lid}`).closedAt, s.fb.docs.get(`class_lessons/${lid}`).closeAt);
        assert.strictEqual(s.fb.docs.get(`class_rooms/${RID}/access/now`).liveLid, '');
    } finally { s.close(); }
});

test('3시간 지난 뒤: 상태 바꾸기는 409 로 닫히고, 정리 작업 없이도 새 수업을 열 수 있다', async () => {
    const s = await setup();
    try {
        const lid = (await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' })).body.lid;
        s.clock.add(AUTO_CLOSE_MS + 1);
        const st = await s.call('POST', `/lessons/${lid}/state`, { teacher: 'u1', body: { page: 2 } });
        assert.strictEqual(st.status, 409);
        assert.strictEqual(s.fb.docs.get(`class_lessons/${lid}`).status, 'ended');
        const lid2 = 'unused';
        const r = await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' });
        assert.strictEqual(r.status, 201); assert.notStrictEqual(r.body.lid, lid2);
        assert.strictEqual(s.fb.docs.get(`class_rooms/${RID}/access/now`).liveLid, r.body.lid);
    } finally { s.close(); }
});

test('3시간 지난 수업이 남아 있어도(아무도 안 건드림) 새 수업 열기가 앞 수업을 닫는다', async () => {
    const s = await setup();
    try {
        const lid = (await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' })).body.lid;
        s.clock.add(AUTO_CLOSE_MS + 5000);
        const r = await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' });
        assert.strictEqual(r.status, 201);
        assert.strictEqual(s.fb.docs.get(`class_lessons/${lid}`).status, 'ended');
    } finally { s.close(); }
});

test('assertLessonWritable: 다른 반 rid 는 403, 없는 수업은 404, 형식 틀린 lid 는 404', async () => {
    const s = await setup();
    try {
        const lid = (await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' })).body.lid;
        await assert.rejects(assertLessonWritable(s.fb, lid, RID2, s.clock.now()), e => e.status === 403);
        await assert.rejects(assertLessonWritable(s.fb, 'labcdefghijkl', RID, s.clock.now()), e => e.status === 404);
        await assert.rejects(assertLessonWritable(s.fb, '../x', RID, s.clock.now()), e => e.status === 404);
    } finally { s.close(); }
});

test('assertLessonWritable: 권한 문서 liveLid 가 다르면(손으로 닫힘을 흉내) 409', async () => {
    const s = await setup();
    try {
        const lid = (await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' })).body.lid;
        s.fb.docs.set(`class_rooms/${RID}/access/now`, { ...s.fb.docs.get(`class_rooms/${RID}/access/now`), liveLid: '' });
        await assert.rejects(assertLessonWritable(s.fb, lid, RID, s.clock.now()), e => e.code === 'lesson_closed');
    } finally { s.close(); }
});

test('학생 수업 토큰: until=min(closeAt, 지금+1시간), 클레임에 lid, no, sid, ver', async () => {
    const s = await setup();
    try {
        const lid = (await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' })).body.lid;
        const r = await s.call('POST', `/lessons/${lid}/token`, { student: `${RID}:3:${SID3}:1` });
        assert.strictEqual(r.status, 200);
        const { claims, uid } = s.fb.calls.tokens.at(-1);
        assert.ok(uid.startsWith('cl_'));
        assert.deepStrictEqual({ ...claims }, { cl: 1, role: 'student', rid: RID, no: 3, sid: SID3, ver: 1, lid, until: s.clock.now() + 3600000 });
        // 끝나기 30분 전이면 until 은 closeAt
        s.clock.add(AUTO_CLOSE_MS - 30 * 60000);
        await s.call('POST', `/lessons/${lid}/token`, { student: `${RID}:3:${SID3}:1` });
        assert.strictEqual(s.fb.calls.tokens.at(-1).claims.until, s.fb.docs.get(`class_lessons/${lid}`).closeAt);
    } finally { s.close(); }
});

test('학생 수업 토큰 거절: 다른 반 학생, ver 다름(퇴장), sid 다름(번호 넘김), 닫힌 수업, 3시간 지남', async () => {
    const s = await setup();
    try {
        const lid = (await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' })).body.lid;
        assert.strictEqual((await s.call('POST', `/lessons/${lid}/token`, { student: `${RID2}:3:${SID3}:1` })).status, 403);
        assert.strictEqual((await s.call('POST', `/lessons/${lid}/token`, { student: `${RID}:3:${SID3}:0` })).status, 401);
        assert.strictEqual((await s.call('POST', `/lessons/${lid}/token`, { student: `${RID}:4:${SID3}:2` })).status, 401);
        assert.strictEqual((await s.call('POST', `/lessons/${lid}/token`, {})).status, 401);
        s.clock.add(AUTO_CLOSE_MS);
        assert.strictEqual((await s.call('POST', `/lessons/${lid}/token`, { student: `${RID}:3:${SID3}:1` })).status, 409);
        const lid2 = (await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' })).body.lid;
        await s.call('POST', `/lessons/${lid2}/close`, { teacher: 'u1' });
        assert.strictEqual((await s.call('POST', `/lessons/${lid2}/token`, { student: `${RID}:3:${SID3}:1` })).status, 409);
    } finally { s.close(); }
});

test('교사 수업 토큰: role teacher, 학생 칸 없음, 남의 반은 403', async () => {
    const s = await setup();
    try {
        const lid = (await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' })).body.lid;
        const r = await s.call('POST', `/lessons/${lid}/teacher-token`, { teacher: 'u1' });
        assert.strictEqual(r.status, 200);
        const c = s.fb.calls.tokens.at(-1).claims;
        assert.strictEqual(c.role, 'teacher'); assert.strictEqual(c.lid, lid); assert.strictEqual(c.no, undefined);
        assert.strictEqual((await s.call('POST', `/lessons/${lid}/teacher-token`, { teacher: 'u2' })).status, 403);
    } finally { s.close(); }
});

test('교사는 닫힌 수업과 자동 닫기 지난 수업도 읽기 토큰을 받는다(돌아보기)', async () => {
    const s = await setup();
    try {
        const lid = (await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' })).body.lid;
        await s.call('POST', `/lessons/${lid}/close`, { teacher: 'u1' });
        const r = await s.call('POST', `/lessons/${lid}/teacher-token`, { teacher: 'u1' });
        assert.strictEqual(r.status, 200); assert.strictEqual(r.body.review, true);
        assert.ok(s.fb.calls.tokens.at(-1).claims.until > s.clock.now(), '닫힌 수업이라도 until 은 지금 뒤');
        const lid2 = (await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' })).body.lid;
        s.clock.add(AUTO_CLOSE_MS + 1);
        const r2 = await s.call('POST', `/lessons/${lid2}/teacher-token`, { teacher: 'u1' });
        assert.strictEqual(r2.status, 200); assert.strictEqual(r2.body.status, 'ended');
        assert.strictEqual((await s.fb.get(`class_lessons/${lid2}`)).status, 'ended', '자동 닫기가 지난 수업은 닫아 둔다');
        assert.strictEqual((await s.fb.get(`class_rooms/${RID}/access/now`)).liveLid, '');
    } finally { s.close(); }
});

test('동의 판 번호가 맞지 않으면 교사 쓰기(열기, 상태, 닫기, 토큰)는 403 consent_required(감사 F6)', async () => {
    const s = await setup();
    try {
        const lid = (await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' })).body.lid;
        await s.fb.update('class_teachers/u1', { consentVer: -1 });
        for (const [m, p] of [['POST', `/rooms/${RID}/lessons`], ['POST', `/lessons/${lid}/state`], ['POST', `/lessons/${lid}/close`], ['POST', `/lessons/${lid}/teacher-token`]]) {
            const r = await s.call(m, p, { teacher: 'u1', body: { page: 2 } });
            assert.strictEqual(r.status, 403, p); assert.strictEqual(r.body.error, 'consent_required', p);
        }
    } finally { s.close(); }
});

test('속도 제한: 상태 바꾸기 초당 10번 넘으면 429 와 Retry-After', async () => {
    const s = await setup();
    try {
        const lid = (await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' })).body.lid;
        let last;
        for (let i = 0; i < 11; i++) last = await s.call('POST', `/lessons/${lid}/state`, { teacher: 'u1', body: { page: i + 1 } });
        assert.strictEqual(last.status, 429); assert.strictEqual(last.headers.get('retry-after'), '1');
    } finally { s.close(); }
});

test('형식 틀린 rid 와 lid 는 404', async () => {
    const s = await setup();
    try {
        assert.strictEqual((await s.call('POST', `/rooms/bad/lessons`, { teacher: 'u1' })).status, 404);
        assert.strictEqual((await s.call('POST', `/lessons/bad/state`, { teacher: 'u1', body: { page: 1 } })).status, 404);
    } finally { s.close(); }
});

test('감사 2차 N5: 수업 토큰 uid 는 고정(교사는 교사와 반, 학생은 sid 로, 반 토큰과 같은 규칙)', async () => {
    const s = await setup();
    try {
        const { tokenUid } = require('../lib/rooms');
        const lid = (await s.call('POST', `/rooms/${RID}/lessons`, { teacher: 'u1' })).body.lid;
        await s.call('POST', `/lessons/${lid}/teacher-token`, { teacher: 'u1' });
        await s.call('POST', `/lessons/${lid}/teacher-token`, { teacher: 'u1' });
        const [a, b] = s.fb.calls.tokens.slice(-2).map(x => x.uid);
        assert.strictEqual(a, b);
        assert.strictEqual(a, tokenUid('teacher:u1:' + RID));
        assert.ok(a.startsWith('cl_') && !a.includes('u1'));
        const r = await s.call('POST', `/lessons/${lid}/token`, { student: `${RID}:3:${SID3}:1` });
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.strictEqual(s.fb.calls.tokens.at(-1).uid, tokenUid(SID3));
    } finally { s.close(); }
});
