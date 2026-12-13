'use strict';
// 줄 B 시험: 동의, 반 만들기, 학생 코드, 입장, 퇴장과 24시간 막힘, 코드 새로 뽑기, 번호 넘기기, 속도 제한
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { createFakeFb } = require('./fakes/fake-fb');
const { createFakeRedis } = require('./fakes/fake-redis');
const { createAuth } = require('../lib/auth');
const { createRouter, CONSENT_VER, RATE, roomCodesKey, withTeacherLock, teacherLockKey } = require('../lib/rooms');
const { K } = require('../lib/shared/redis');
const { createPurge } = require('../lib/purge');

// 운영(Vercel)처럼 요청자 IP 를 x-real-ip 에서 읽게 한다(감사 2차 N4)
process.env.VERCEL = '1';

function setup({ phase = () => 1 } = {}) {
    let t = 1_800_000_000_000;
    const now = () => t;
    const fb = createFakeFb({ now });
    const redis = createFakeRedis({ now });
    // 시험용 구글 검증: 토큰 문자열이 곧 uid
    const google = { verify: async tok => { if (!tok.startsWith('u')) throw Object.assign(new Error('x'), { status: 401, code: 'id_token_invalid' }); return { uid: tok, name: '' }; } };
    const auth = createAuth({ fb, redis, google, now });
    const app = express();
    app.use('/api', createRouter({ fb, redis, auth, now, env: { CLASS_CODE_SECRET: 'test-secret' }, phase }));
    const srv = app.listen(0);
    const base = `http://127.0.0.1:${srv.address().port}/api`;
    async function call(method, path, { body, teacher, pass, ip = '1.1.1.1', dev } = {}) {
        const headers = { 'Content-Type': 'application/json', 'X-Real-IP': ip };
        if (teacher) headers.Authorization = 'Bearer ' + teacher;
        if (pass) headers['X-Class-Pass'] = pass;
        if (dev) headers['X-Device-Id'] = dev;
        const r = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
        return { status: r.status, body: await r.json().catch(() => ({})), headers: r.headers };
    }
    return { fb, redis, call, close: () => srv.close(), tick: ms => { t += ms; }, now };
}
async function consent(s, uid = 'u1') {
    const r = await s.call('POST', '/teacher/consent', { teacher: uid, body: { ver: CONSENT_VER, agree: true, name: '권 선생님' } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
}
async function makeRoom(s, uid = 'u1', seats = 5) {
    const r = await s.call('POST', '/rooms', { teacher: uid, body: { name: '4학년 2반', seats } });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    return r.body;
}

test('동의 없이는 반을 못 만들고, 동의하면 만든다. 코드 원문은 저장하지 않는다', async () => {
    const s = setup();
    try {
        let r = await s.call('POST', '/teacher/session', { teacher: 'u1' });
        assert.strictEqual(r.body.consented, false);
        r = await s.call('POST', '/rooms', { teacher: 'u1', body: { name: 'a', seats: 3 } });
        assert.strictEqual(r.body.error, 'consent_required');
        r = await s.call('POST', '/teacher/consent', { teacher: 'u1', body: { ver: CONSENT_VER + 1, agree: true, name: 'x' } });
        assert.strictEqual(r.body.error, 'consent_outdated');
        r = await s.call('POST', '/teacher/consent', { teacher: 'u1', body: { ver: CONSENT_VER, agree: false, name: 'x' } });
        assert.strictEqual(r.body.error, 'consent_required');
        await consent(s);
        const t = s.fb.docs.get('class_teachers/u1');
        assert.strictEqual(t.consentVer, CONSENT_VER); assert.ok(t.consentAt);
        const room = await makeRoom(s, 'u1', 5);
        assert.strictEqual(room.codes.length, 5);
        assert.match(room.codes[0].code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
        const dump = JSON.stringify([...s.fb.docs.values()]) + JSON.stringify([...s.redis.data.entries()].map(([k, v]) => [k, v.v instanceof Map ? [...v.v] : v.v]));
        for (const c of room.codes) assert.ok(!dump.includes(c.code.replace('-', '')), '코드 원문이 저장되면 안 된다');
        const acc = s.fb.docs.get(`class_rooms/${room.room.rid}/access/now`);
        assert.strictEqual(acc.liveLid, '');
        assert.strictEqual(Object.keys(acc.seats).length, 5);
        r = await s.call('POST', '/teacher/session', { teacher: 'u1' });
        assert.strictEqual(r.body.consented, true); assert.strictEqual(r.body.rooms.length, 1);
    } finally { s.close(); }
});

test('phase 0 교사 session과 consent는 UID 단위 분당 10회로 제한한다', async () => {
    const s = setup({ phase: () => 0 });
    try {
        for (let i = 0; i < 6; i++) {
            const r = await s.call('POST', '/teacher/session', { teacher: 'u-session' });
            assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        }
        for (let i = 0; i < 4; i++) {
            const r = await s.call('POST', '/teacher/consent', {
                teacher: 'u-session', body: { ver: CONSENT_VER, agree: true, name: '화면 이름' }
            });
            assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        }
        const readsBeforeBlockedSession = s.fb.calls.n;
        let r = await s.call('POST', '/teacher/session', { teacher: 'u-session' });
        assert.strictEqual(r.status, 429);
        assert.strictEqual(s.fb.calls.n, readsBeforeBlockedSession, '한도 초과 session은 Firestore를 읽지 않아야 함');

        for (let i = 0; i < 10; i++) {
            r = await s.call('POST', '/teacher/consent', {
                teacher: 'u-consent', body: { ver: CONSENT_VER, agree: true, name: '화면 이름' }
            });
            assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        }
        const readsBeforeBlockedConsent = s.fb.calls.n;
        r = await s.call('POST', '/teacher/consent', {
            teacher: 'u-consent', body: { ver: CONSENT_VER, agree: true, name: '화면 이름' }
        });
        assert.strictEqual(r.status, 429);
        assert.strictEqual(s.fb.calls.n, readsBeforeBlockedConsent, '한도 초과 consent는 Firestore를 읽지 않아야 함');

        const rateKeys = [...s.redis.data.keys()].filter(key => key.startsWith('class:rl:'));
        assert.ok(rateKeys.length > 0, 'phase 0 요청 카운터를 저장해야 함');
        assert.ok(rateKeys.every(key => !key.includes('u-session') && !key.includes('u-consent')),
            'Redis rate-limit 키에 원 UID가 포함되면 안 됨');
    } finally { s.close(); }
});

test('phase 0에서 최신 동의가 없는 교사 session은 lastLoginAt을 갱신하지 않는다', async () => {
    const s = setup({ phase: () => 0 });
    const uid = 'u-phase-zero-no-consent';
    const path = `class_teachers/${uid}`;
    const previousLogin = 123456789;
    try {
        s.fb.docs.set(path, { name: '테스트 화면 이름', consentVer: CONSENT_VER - 1, lastLoginAt: previousLogin });
        const callsBefore = s.fb.calls.n;
        const r = await s.call('POST', '/teacher/session', { teacher: uid });
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.strictEqual(r.body.consented, false);
        assert.deepStrictEqual(r.body.rooms, []);
        assert.strictEqual(s.fb.docs.get(path).lastLoginAt, previousLogin);
        assert.strictEqual(s.fb.calls.n - callsBefore, 1, '교사 문서 조회 외에는 쓰기가 없어야 함');
    } finally { s.close(); }
});

test('교사 계정당 학생 칸 합계 30명', async () => {
    const s = setup();
    try {
        await consent(s);
        await makeRoom(s, 'u1', 20);
        let r = await s.call('POST', '/rooms', { teacher: 'u1', body: { name: 'b', seats: 11 } });
        assert.strictEqual(r.body.error, 'student_limit');
        r = await s.call('POST', '/rooms', { teacher: 'u1', body: { name: 'b', seats: 10 } });
        assert.strictEqual(r.status, 201);
        r = await s.call('POST', '/rooms', { teacher: 'u1', body: { name: 'c', seats: 31 } });
        assert.strictEqual(r.body.error, 'seats_range');
    } finally { s.close(); }
});

test('학생은 코드로 들어오고, 처음엔 별명을 받는다. 다른 반 주인은 좌석을 못 바꾼다', async () => {
    const s = setup();
    try {
        await consent(s); await consent(s, 'u2');
        const room = await makeRoom(s);
        const code = room.codes[2].code;
        let r = await s.call('POST', '/join', { body: { code } });
        assert.strictEqual(r.body.error, 'nick_required');
        r = await s.call('POST', '/join', { body: { code: code.toLowerCase(), nick: '별빛' } });
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.strictEqual(r.body.no, 3); assert.strictEqual(r.body.nick, '별빛');
        assert.ok(r.body.pass && r.body.token.token);
        const indexedRoomKeys = await s.redis.hgetall(K.roomKeys(room.room.rid));
        const passKey = s.redis.keysLike(/^class:pt:/)[0];
        assert.strictEqual(indexedRoomKeys[passKey], '1', '학생 출입증 전체 키를 반 Redis 키 목록에 등록');
        assert.strictEqual(r.body.lesson, null);
        assert.strictEqual(r.body.personalDevices, false);
        const claims = s.fb.calls.tokens.at(-1).claims;
        assert.deepStrictEqual([claims.cl, claims.role, claims.no], [1, 'student', 3]);
        assert.ok(!('lid' in claims));
        // 다시 들어오면 별명 그대로
        r = await s.call('POST', '/join', { body: { code } });
        assert.strictEqual(r.status, 200); assert.strictEqual(r.body.nick, '별빛');
        r = await s.call('POST', `/rooms/${room.room.rid}/seats/3/kick`, { teacher: 'u2' });
        assert.strictEqual(r.body.error, 'not_owner');
        r = await s.call('POST', '/join', { body: { code: 'ABCD-EFGH' } });
        assert.strictEqual(r.body.error, 'code_wrong');
    } finally { s.close(); }
});

test('purge UID 잠금이 교사 토큰 발급보다 먼저면 토큰을 발급하지 않는다', async () => {
    const s = setup();
    let unlock;
    try {
        await consent(s);
        const { room } = await makeRoom(s, 'u1', 2);
        const rid = room.rid;
        const key = teacherLockKey('u1');
        const held = withTeacherLock(s.redis, 'u1', async () => new Promise(resolve => { unlock = resolve; }));
        while (!unlock) await new Promise(resolve => setImmediate(resolve));

        const originalSet = s.redis.set.bind(s.redis);
        let attempted;
        const waiting = new Promise(resolve => { attempted = resolve; });
        s.redis.set = async (k, ...args) => { if (k === key) attempted(); return originalSet(k, ...args); };
        const tokenRequest = s.call('POST', `/rooms/${rid}/teacher`, { teacher: 'u1' });
        await waiting;
        await s.fb.runTransaction(async tx => {
            await tx.get(`class_rooms/${rid}`);
            const access = await tx.get(`class_rooms/${rid}/access/now`);
            const seats = Object.fromEntries(Object.entries(access.seats).map(([no, seat]) => [no, { ...seat, ver: seat.ver + 1 }]));
            tx.update(`class_rooms/${rid}`, { owner: '', status: 'deleting', deletedAt: s.now() });
            tx.update(`class_rooms/${rid}/access/now`, { liveLid: '', seats });
        });
        unlock();
        const result = await tokenRequest;
        await held;
        assert.notStrictEqual(result.status, 200);
        assert.strictEqual(s.fb.calls.tokens.length, 0, 'purge 이후 교사 custom token을 만들면 안 됨');
    } finally { if (unlock) unlock(); s.close(); }
});

test('교사 토큰 발급이 UID 잠금을 먼저 얻으면 purge는 대기하고 토큰 발급 뒤 반을 정리한다', async () => {
    const s = setup();
    try {
        await consent(s);
        const { room } = await makeRoom(s, 'u1', 2);
        const rid = room.rid;
        let reachedToken, releaseToken;
        const atToken = new Promise(resolve => { reachedToken = resolve; });
        const holdToken = new Promise(resolve => { releaseToken = resolve; });
        const originalCreate = s.fb.createCustomToken.bind(s.fb);
        s.fb.createCustomToken = async (...args) => {
            reachedToken();
            await holdToken;
            return originalCreate(...args);
        };

        const tokenRequest = s.call('POST', `/rooms/${rid}/teacher`, { teacher: 'u1' });
        await atToken;
        await s.redis.set(K.purgeRedisMigration, '1');
        const purge = createPurge({ fb: s.fb, redis: s.redis, now: s.now });
        const busy = await purge.purgeRoom(rid, s.now() + 60000);
        assert.strictEqual(busy, false, '토큰 발급이 잠금을 먼저 얻었으면 purge는 기다리거나 실패 없이 보류');
        releaseToken();
        const tokenResponse = await tokenRequest;
        assert.strictEqual(tokenResponse.status, 200, JSON.stringify(tokenResponse.body));
        assert.ok(tokenResponse.body.token);
        assert.strictEqual(await purge.purgeRoom(rid, s.now() + 60000), true);
        assert.strictEqual(s.fb.docs.has(`class_rooms/${rid}`), false);
    } finally { s.close(); }
});

test('purge room 전이 후 join의 마지막 transaction이 실패하고 임시 출입증을 지운다', async () => {
    const s = setup();
    try {
        await consent(s);
        const { room, codes } = await makeRoom(s, 'u1', 1);
        const rid = room.rid;
        let accessReads = 0, reachedFinalRead, releaseFinalRead;
        const atFinalRead = new Promise(resolve => { reachedFinalRead = resolve; });
        const holdFinalRead = new Promise(resolve => { releaseFinalRead = resolve; });
        s.fb.hooks.beforeOp = async (op, path) => {
            if (op === 'get' && path === `class_rooms/${rid}/access/now` && ++accessReads === 2) {
                s.fb.hooks.beforeOp = null;
                reachedFinalRead();
                await holdFinalRead;
            }
        };
        const joining = s.call('POST', '/join', { body: { code: codes[0].code, nick: '별빛' } });
        await atFinalRead;
        const purge = createPurge({ fb: s.fb, redis: s.redis, now: s.now });
        assert.strictEqual(await purge.purgeRoom(rid, s.now() + 60000), true);
        releaseFinalRead();
        const result = await joining;
        assert.strictEqual(result.status, 409);
        assert.strictEqual(result.body.error, 'code_changed');
        assert.strictEqual(s.redis.keysLike(/^class:pt:/).length, 0, 'purge와 겹친 join 임시 pass를 남기지 않음');
        assert.strictEqual(s.fb.docs.has(`class_rooms/${rid}`), false);
        assert.strictEqual(s.fb.docs.has(`class_rooms/${rid}/access/now`), false);
    } finally { s.close(); }
});

test('join transaction이 purge보다 먼저 커밋되면 purge가 등록된 출입증을 제거한다', async () => {
    const s = setup();
    try {
        await consent(s);
        const { room, codes } = await makeRoom(s, 'u1', 1);
        const rid = room.rid;
        await s.fb.set(`class_teachers/u1`, { name: '화면 이름', consentVer: CONSENT_VER, lastLoginAt: s.now() });
        const joined = await s.call('POST', '/join', { body: { code: codes[0].code, nick: '별빛' } });
        assert.strictEqual(joined.status, 200, JSON.stringify(joined.body));
        assert.strictEqual(s.redis.keysLike(/^class:pt:/).length, 1);

        const purge = createPurge({ fb: s.fb, redis: s.redis, now: s.now });
        assert.strictEqual(await purge.purgeRoom(rid, s.now() + 60000), true);
        assert.strictEqual(s.redis.keysLike(/^class:pt:/).length, 0, 'room index에 등록된 pass를 purge가 제거');
        assert.strictEqual(s.fb.docs.has(`class_rooms/${rid}`), false);
        assert.strictEqual(s.fb.docs.has(`class_rooms/${rid}/access/now`), false);
    } finally { s.close(); }
});

test('진행 중 수업이 있으면 수업 토큰도 준다(until 은 자동 닫기 시각을 넘지 않음)', async () => {
    const s = setup();
    try {
        await consent(s);
        const room = await makeRoom(s);
        const rid = room.room.rid;
        const closeAt = s.now() + 1800000;
        s.fb.docs.set('class_lessons/labc123456789', { rid, status: 'live', closeAt });
        s.fb.docs.set(`class_rooms/${rid}/access/now`, { ...s.fb.docs.get(`class_rooms/${rid}/access/now`), liveLid: 'labc123456789' });
        const r = await s.call('POST', '/join', { body: { code: room.codes[0].code, nick: '하나' } });
        assert.strictEqual(r.body.lesson.lid, 'labc123456789');
        const lc = s.fb.calls.tokens.at(-1).claims;
        assert.strictEqual(lc.lid, 'labc123456789');
        assert.strictEqual(lc.until, closeAt);
        const rf = await s.call('POST', '/refresh', { pass: r.body.pass });
        assert.strictEqual(rf.status, 200); assert.strictEqual(rf.body.lesson.lid, 'labc123456789');
    } finally { s.close(); }
});

test('퇴장: 옛 출입증 바로 무효, 같은 코드 24시간 막힘, 일찍 풀기, 기록 주인(sid) 그대로', async () => {
    const s = setup();
    try {
        await consent(s);
        const room = await makeRoom(s);
        const rid = room.room.rid, code = room.codes[1].code;
        const j = await s.call('POST', '/join', { body: { code, nick: '둘' } });
        const sid0 = s.fb.docs.get(`class_rooms/${rid}/access/now`).seats['2'].sid;
        let r = await s.call('POST', '/refresh', { pass: j.body.pass });
        assert.strictEqual(r.status, 200);
        r = await s.call('POST', `/rooms/${rid}/seats/2/kick`, { teacher: 'u1' });
        assert.strictEqual(r.status, 200);
        const acc = s.fb.docs.get(`class_rooms/${rid}/access/now`);
        assert.strictEqual(acc.seats['2'].ver, 2); assert.strictEqual(acc.seats['2'].sid, sid0);
        r = await s.call('POST', '/refresh', { pass: j.body.pass });
        assert.strictEqual(r.status, 403); assert.strictEqual(r.body.error, 'blocked');
        r = await s.call('POST', '/join', { body: { code } });
        assert.strictEqual(r.body.error, 'blocked'); assert.ok(r.body.until > s.now());
        s.tick(23 * 3600000);
        r = await s.call('POST', '/join', { body: { code } });
        assert.strictEqual(r.body.error, 'blocked');
        // 교사가 일찍 풀기
        r = await s.call('POST', `/rooms/${rid}/seats/2/unblock`, { teacher: 'u1' });
        assert.strictEqual(r.status, 200);
        r = await s.call('POST', '/join', { body: { code } });
        assert.strictEqual(r.status, 200);
        // 옛 출입증은 ver 가 바뀌어 계속 무효
        r = await s.call('POST', '/refresh', { pass: j.body.pass });
        assert.strictEqual(r.body.error, 'pass_revoked');
        assert.strictEqual(s.fb.calls.tokens.at(-1).claims.ver, 2);
    } finally { s.close(); }
});

test('퇴장 막힘은 24시간 뒤 저절로 풀린다', async () => {
    const s = setup();
    try {
        await consent(s);
        const room = await makeRoom(s);
        const code = room.codes[0].code;
        await s.call('POST', '/join', { body: { code, nick: 'a' } });
        await s.call('POST', `/rooms/${room.room.rid}/seats/1/kick`, { teacher: 'u1' });
        s.tick(24 * 3600000 + 1000);
        const r = await s.call('POST', '/join', { body: { code } });
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    } finally { s.close(); }
});

test('코드 새로 뽑기: 옛 코드와 출입증 무효, sid 유지. 번호 넘기기: sid 새로, 별명 지움', async () => {
    const s = setup();
    try {
        await consent(s);
        const room = await makeRoom(s);
        const rid = room.room.rid, old = room.codes[3].code;
        const j = await s.call('POST', '/join', { body: { code: old, nick: '넷' } });
        const sid0 = s.fb.docs.get(`class_rooms/${rid}/access/now`).seats['4'].sid;
        let r = await s.call('POST', `/rooms/${rid}/seats/4/reissue`, { teacher: 'u1' });
        const fresh = r.body.code;
        assert.notStrictEqual(fresh, old);
        assert.strictEqual((await s.call('POST', '/join', { body: { code: old } })).body.error, 'code_wrong');
        assert.strictEqual((await s.call('POST', '/refresh', { pass: j.body.pass })).body.error, 'pass_revoked');
        r = await s.call('POST', '/join', { body: { code: fresh } });
        assert.strictEqual(r.body.nick, '넷');
        assert.strictEqual(s.fb.docs.get(`class_rooms/${rid}/access/now`).seats['4'].sid, sid0);
        r = await s.call('POST', `/rooms/${rid}/seats/4/reassign`, { teacher: 'u1' });
        const acc = s.fb.docs.get(`class_rooms/${rid}/access/now`).seats['4'];
        assert.notStrictEqual(acc.sid, sid0); assert.strictEqual(acc.ver, 3);
        assert.strictEqual((await s.call('POST', '/join', { body: { code: fresh } })).body.error, 'code_wrong');
        r = await s.call('POST', '/join', { body: { code: r.body.code } });
        assert.strictEqual(r.body.error, 'nick_required', '새 학생은 별명을 새로 쓴다');
        assert.strictEqual(Object.keys(await s.redis.hgetall(roomCodesKey(rid))).length, 5);
    } finally { s.close(); }
});

test('권한 문서의 liveLid 는 좌석 바꾸기가 건드리지 않는다', async () => {
    const s = setup();
    try {
        await consent(s);
        const room = await makeRoom(s);
        const p = `class_rooms/${room.room.rid}/access/now`;
        s.fb.docs.set(p, { ...s.fb.docs.get(p), liveLid: 'lzzzzzzzzzzzz' });
        await s.call('POST', `/rooms/${room.room.rid}/seats/1/kick`, { teacher: 'u1' });
        await s.call('POST', `/rooms/${room.room.rid}/seats/2/reassign`, { teacher: 'u1' });
        assert.strictEqual(s.fb.docs.get(p).liveLid, 'lzzzzzzzzzzzz');
    } finally { s.close(); }
});

test('틀린 코드는 같은 IP 분당 30번, 같은 기기 분당 10번, 429 에 Retry-After', async () => {
    const s = setup();
    try {
        await consent(s);
        const room = await makeRoom(s);
        for (let i = 0; i < 30; i++) assert.strictEqual((await s.call('POST', '/join', { body: { code: 'ZZZZ-ZZZZ' }, ip: '9.9.9.9' })).body.error, 'code_wrong');
        let r = await s.call('POST', '/join', { body: { code: room.codes[0].code, nick: 'a' }, ip: '9.9.9.9' });
        assert.strictEqual(r.status, 429); assert.ok(Number(r.headers.get('retry-after')) >= 1);
        r = await s.call('POST', '/join', { body: { code: room.codes[0].code, nick: 'a' }, ip: '8.8.8.8' });
        assert.strictEqual(r.status, 200, '다른 IP 는 영향 없음');
        s.tick(60000);
        r = await s.call('POST', '/join', { body: { code: room.codes[0].code }, ip: '9.9.9.9' });
        assert.strictEqual(r.status, 200, '다음 분에는 풀린다');
        for (let i = 0; i < 10; i++) await s.call('POST', '/join', { body: { code: room.codes[1].code, nick: 'b' }, ip: `7.7.7.${i}`, dev: 'd1' });
        r = await s.call('POST', '/join', { body: { code: room.codes[1].code }, ip: '7.7.7.99', dev: 'd1' });
        assert.strictEqual(r.status, 429);
    } finally { s.close(); }
});

test('맞는 코드는 같은 IP 에서 한 반 30명이 연달아 들어와도 막히지 않는다', async () => {
    const s = setup();
    try {
        await consent(s);
        const room = await makeRoom(s, 'u1', 30);
        for (const c of room.codes) {
            const r = await s.call('POST', '/join', { body: { code: c.code, nick: 'n' + c.no }, ip: '5.5.5.5', dev: 'dev' + c.no });
            assert.strictEqual(r.status, 200);
        }
    } finally { s.close(); }
});

test('구글 로그인 없거나 틀리면 401, 탈퇴하면 반과 코드 색인과 동의 기록이 지워진다', async () => {
    const s = setup();
    try {
        assert.strictEqual((await s.call('POST', '/rooms', { body: { name: 'a', seats: 1 } })).status, 401);
        assert.strictEqual((await s.call('POST', '/rooms', { teacher: 'bad', body: { name: 'a', seats: 1 } })).status, 401);
        await consent(s);
        const room = await makeRoom(s, 'u1', 3);
        const rid = room.room.rid;
        const existingLesson = 'labcdefghijkl';
        s.fb.docs.set(`class_lessons/${existingLesson}`, { rid, status: 'ended', closeAt: s.now() });
        const j = await s.call('POST', '/join', { body: { code: room.codes[1].code, nick: 'b' } });
        const r = await s.call('DELETE', '/teacher', { teacher: 'u1' });
        assert.strictEqual(r.body.rooms, 1);
        // 탈퇴는 반 자료를 먼저 정리 대기열에 넣고, 공유 Firebase Auth 계정은 유지한다.
        const R = s.fb.docs.get(`class_rooms/${rid}`);
        assert.strictEqual(R.owner, ''); assert.strictEqual(R.status, 'deleting');
        const queued = Object.keys(await s.redis.hgetall('class:purge'));
        assert.ok(queued.includes(rid));
        assert.ok(queued.includes(existingLesson), '반 소유권 변경 전에 기존 수업도 정리 대기열에 넣는다');
        assert.ok(!s.fb.docs.has('class_teachers/u1'));
        assert.deepStrictEqual(s.fb.calls.authDeleted || [], []);
        assert.strictEqual(s.redis.keysLike(/^class:code:/).length, 0);
        assert.strictEqual((await s.call('POST', '/join', { body: { code: room.codes[0].code, nick: 'a' } })).body.error, 'code_wrong');
        // 이미 들어와 있던 학생 출입증도 바로 끊긴다(ver 올림)
        assert.strictEqual((await s.call('POST', '/refresh', { pass: j.body.pass })).body.error, 'pass_revoked');
    } finally { s.close(); }
});

test('반 생성과 동시에 시작한 탈퇴는 생성 잠금이 풀린 뒤 새 반과 코드를 정리한다', async () => {
    const s = setup();
    try {
        await consent(s);
        let entered;
        const atRoomWrite = new Promise(resolve => { entered = resolve; });
        let releaseWrite;
        const writeBarrier = new Promise(resolve => { releaseWrite = resolve; });
        let paused = false;
        s.fb.hooks.beforeOp = async (op, path) => {
            if (!paused && op === 'set' && /^class_rooms\/r[a-z0-9]{12}$/.test(path)) {
                paused = true;
                entered();
                await writeBarrier;
            }
        };

        const createPromise = s.call('POST', '/rooms', { teacher: 'u1', body: { name: '동시 반', seats: 3 } });
        await atRoomWrite;
        const withdrawPromise = s.call('DELETE', '/teacher', { teacher: 'u1' });
        await new Promise(resolve => setTimeout(resolve, 20));
        releaseWrite();
        const created = await createPromise;
        const withdrawn = await withdrawPromise;
        assert.strictEqual(created.status, 201, JSON.stringify(created.body));
        assert.strictEqual(withdrawn.status, 200, JSON.stringify(withdrawn.body));
        const rid = created.body.room.rid;
        assert.strictEqual(s.fb.docs.get(`class_rooms/${rid}`).owner, '');
        assert.strictEqual(s.fb.docs.get(`class_rooms/${rid}`).status, 'deleting');
        assert.strictEqual(Object.keys((await s.redis.hgetall(roomCodesKey(rid))) || {}).length, 0, '탈퇴가 코드 색인을 제거해야 함');
        assert.strictEqual(s.redis.keysLike(/^class:code:/).length, 0);
        assert.ok(Object.keys((await s.redis.hgetall(K.purge)) || {}).includes(rid), '탈퇴 후 새 반도 정리 대기열에 있어야 함');
    } finally { s.close(); }
});

test('동의 쓰기와 탈퇴는 같은 UID 잠금으로 직렬화해 탈퇴 뒤 교사 문서가 다시 생기지 않는다', async () => {
    const s = setup();
    try {
        let entered;
        const atConsentWrite = new Promise(resolve => { entered = resolve; });
        let releaseWrite;
        const writeBarrier = new Promise(resolve => { releaseWrite = resolve; });
        let paused = false;
        s.fb.hooks.beforeOp = async (op, path) => {
            if (!paused && op === 'set' && path === 'class_teachers/u1') {
                paused = true;
                entered();
                await writeBarrier;
            }
        };

        const consentPromise = s.call('POST', '/teacher/consent', {
            teacher: 'u1', body: { ver: CONSENT_VER, agree: true, name: '화면 이름' }
        });
        await atConsentWrite;
        const withdrawPromise = s.call('DELETE', '/teacher', { teacher: 'u1' });
        await new Promise(resolve => setTimeout(resolve, 20));
        releaseWrite();
        const consentResult = await consentPromise;
        const withdrawResult = await withdrawPromise;
        assert.strictEqual(consentResult.status, 200, JSON.stringify(consentResult.body));
        assert.strictEqual(withdrawResult.status, 200, JSON.stringify(withdrawResult.body));
        assert.strictEqual(s.fb.docs.has('class_teachers/u1'), false);
    } finally { s.close(); }
});

test('탈퇴 잠금이 잡힌 동안에는 같은 UID 동의 요청이 교사 문서를 다시 만들지 못한다', async () => {
    const s = setup();
    try {
        await consent(s);
        let entered;
        const atTeacherDelete = new Promise(resolve => { entered = resolve; });
        let releaseDelete;
        const deleteBarrier = new Promise(resolve => { releaseDelete = resolve; });
        let paused = false;
        s.fb.hooks.beforeOp = async (op, path) => {
            if (!paused && op === 'delete' && path === 'class_teachers/u1') {
                paused = true;
                entered();
                await deleteBarrier;
            }
        };

        const withdrawPromise = s.call('DELETE', '/teacher', { teacher: 'u1' });
        await atTeacherDelete;
        const consentResult = await s.call('POST', '/teacher/consent', {
            teacher: 'u1', body: { ver: CONSENT_VER, agree: true, name: '새 동의' }
        });
        const teacherStillExistsBeforeRelease = s.fb.docs.has('class_teachers/u1');
        releaseDelete();
        const withdrawn = await withdrawPromise;
        assert.strictEqual(consentResult.status, 409);
        assert.strictEqual(teacherStillExistsBeforeRelease, true, '탈퇴의 delete가 끝나기 전에는 원 문서가 남아야 함');
        assert.strictEqual(withdrawn.status, 200);
        assert.strictEqual(s.fb.docs.has('class_teachers/u1'), false, '탈퇴 완료 뒤 동의 요청으로 문서가 재생성되면 안 됨');
    } finally { s.close(); }
});

test('교사 탈퇴는 UID 기준 분당 3회로 제한하며 초과 요청은 저장소 처리 전에 막는다', async () => {
    const s = setup();
    try {
        let last;
        for (let i = 0; i < RATE.teacherWithdrawPerMin + 1; i++) {
            last = await s.call('DELETE', '/teacher', { teacher: 'u-withdraw-rate' });
        }
        assert.strictEqual(RATE.teacherWithdrawPerMin, 3);
        assert.strictEqual(last.status, 429);
        assert.ok(last.headers.get('retry-after'));
    } finally { s.close(); }
});

test('교사 잠금은 만료를 갱신하고 소유자가 바뀌었으면 다른 잠금을 지우지 않는다', async () => {
    const s = setup();
    const uid = 'u-lock-test', key = teacherLockKey(uid);
    try {
        await withTeacherLock(s.redis, uid, async lease => {
            for (let i = 0; i < 12; i++) {
                await new Promise(resolve => setTimeout(resolve, 100));
                s.tick(100);
            }
            await lease.assertOwned();
            assert.ok(await s.redis.get(key), '연장된 잠금이 오래 기다리는 작업 중 유지되어야 함');
        }, { ttlSec: 1 });
        assert.strictEqual(await s.redis.get(key), null, '정상 종료 때 소유자 잠금 해제');

        await assert.rejects(() => withTeacherLock(s.redis, uid, async lease => {
            s.tick(1001); // 이전 lease 만료
            assert.strictEqual(await s.redis.set(key, 'new-owner', { nx: true, ex: 30 }), 'OK');
            await lease.assertOwned();
        }, { ttlSec: 1 }), error => error.code === 'teacher_lock_lost');
        assert.strictEqual(await s.redis.get(key), 'new-owner', '옛 작업이 새 소유자의 잠금을 지우면 안 됨');
    } finally { s.close(); }
});

test('반 생성 중 Firestore 실패는 해당 반의 부분 문서와 코드를 정리하고 UID 잠금을 해제한다', async () => {
    const s = setup();
    try {
        await consent(s);
        const originalSet = s.fb.set.bind(s.fb);
        let failAccess = true;
        s.fb.set = async (path, data) => {
            if (failAccess && /class_rooms\/r[a-z0-9]{12}\/access\/now/.test(path)) {
                failAccess = false;
                throw Object.assign(new Error('simulated write failure'), { status: 503, code: 'unavailable' });
            }
            return originalSet(path, data);
        };
        let result = await s.call('POST', '/rooms', { teacher: 'u1', body: { name: '실패 반', seats: 2 } });
        assert.strictEqual(result.status, 503);
        assert.strictEqual([...s.fb.docs.keys()].filter(p => p.startsWith('class_rooms/')).length, 0);
        assert.strictEqual(s.redis.keysLike(/^class:code:/).length, 0);
        result = await s.call('POST', '/rooms', { teacher: 'u1', body: { name: '재시도 반', seats: 2 } });
        assert.strictEqual(result.status, 201, JSON.stringify(result.body));
    } finally { s.close(); }
});

test('탈퇴가 좌석 코드 재발급보다 먼저 이기면 이전에 시작한 재발급은 삭제 반에서 새 코드를 만들지 못한다', async () => {
    const s = setup();
    try {
        await consent(s);
        const room = await makeRoom(s, 'u1', 2);
        const rid = room.room.rid;
        const codeKey = K.code((await s.redis.hget(roomCodesKey(rid), '1')));
        let codeWriteEntered;
        const atNewCode = new Promise(resolve => { codeWriteEntered = resolve; });
        let releaseCodeWrite;
        const codeWriteBarrier = new Promise(resolve => { releaseCodeWrite = resolve; });
        const originalSet = s.redis.set.bind(s.redis);
        let pauseOnce = true;
        s.redis.set = async (key, ...args) => {
            if (pauseOnce && key.startsWith('class:code:') && key !== codeKey) {
                pauseOnce = false;
                codeWriteEntered();
                await codeWriteBarrier;
            }
            return originalSet(key, ...args);
        };

        const reissuePromise = s.call('POST', `/rooms/${rid}/seats/1/reissue`, { teacher: 'u1' });
        await atNewCode;
        const withdrawPromise = s.call('DELETE', '/teacher', { teacher: 'u1' });
        await new Promise(resolve => setTimeout(resolve, 20));
        releaseCodeWrite();
        const reissue = await reissuePromise;
        const withdrawn = await withdrawPromise;
        assert.strictEqual(reissue.status, 200, JSON.stringify(reissue.body));
        assert.strictEqual(withdrawn.status, 200, JSON.stringify(withdrawn.body));
        const roomDoc = s.fb.docs.get(`class_rooms/${rid}`);
        assert.strictEqual(roomDoc.owner, '');
        assert.strictEqual(roomDoc.status, 'deleting');
        assert.strictEqual(s.redis.keysLike(/^class:code:/).length, 0);
        const attempted = await s.call('POST', '/join', { body: { code: reissue.body.code, nick: '새 학생' } });
        assert.strictEqual(attempted.status, 404);
        assert.strictEqual(attempted.body.error, 'code_wrong');
    } finally { s.close(); }
});

test('join rejects a code when its room has no owner or is deleting even if a stale code index remains', async () => {
    const s = setup();
    try {
        await consent(s);
        const room = await makeRoom(s, 'u1', 1);
        const rid = room.room.rid;
        await s.fb.update(`class_rooms/${rid}`, { owner: '', status: 'deleting' });
        const r = await s.call('POST', '/join', { body: { code: room.codes[0].code, nick: '학생' } });
        assert.strictEqual(r.status, 404);
        assert.strictEqual(r.body.error, 'code_wrong');
        assert.strictEqual(s.redis.keysLike(/^class:pt:/).length, 0);
    } finally { s.close(); }
});

test('탈퇴 대기열 기록 실패 시 반 주인·교사 기록·코드와 접근 권한을 변경하지 않는다', async () => {
    const s = setup();
    try {
        await consent(s);
        const room = await makeRoom(s, 'u1', 2);
        const rid = room.room.rid;
        const queuedLesson = 'labcdefghijkl';
        s.fb.docs.set(`class_lessons/${queuedLesson}`, { rid, status: 'ended', closeAt: s.now() });
        const accessPath = `class_rooms/${rid}/access/now`;
        const accessBefore = JSON.parse(JSON.stringify(s.fb.docs.get(accessPath)));
        const codeHash = await s.redis.hget(roomCodesKey(rid), '1');
        const originalHset = s.redis.hset.bind(s.redis);
        s.redis.hset = async (key, ...args) => {
            if (key === K.purge) throw Object.assign(new Error('queue unavailable'), { code: 'redis_down', status: 503 });
            return originalHset(key, ...args);
        };

        const r = await s.call('DELETE', '/teacher', { teacher: 'u1' });
        assert.strictEqual(r.status, 503, JSON.stringify(r.body));
        assert.strictEqual(s.fb.docs.get(`class_rooms/${rid}`).owner, 'u1');
        assert.strictEqual(s.fb.docs.get(`class_rooms/${rid}`).status, undefined);
        assert.deepStrictEqual(s.fb.docs.get(accessPath), accessBefore);
        assert.strictEqual(s.fb.docs.has('class_teachers/u1'), true);
        assert.ok(await s.redis.get(K.code(codeHash)), '학생 코드가 유지되어야 함');
        assert.strictEqual(Object.keys((await s.redis.hgetall(K.purge)) || {}).length, 0);
        s.redis.hset = originalHset;
        const retry = await s.call('DELETE', '/teacher', { teacher: 'u1' });
        assert.strictEqual(retry.status, 200, JSON.stringify(retry.body));
        assert.strictEqual(s.fb.docs.get(`class_rooms/${rid}`).owner, '', '실패 후 재시도에서 반 탈퇴가 완료되어야 함');
    } finally { s.close(); }
});

test('auth.student 미들웨어: 권한 문서 ver 가 다르면 거절', async () => {
    const s = setup();
    try {
        await consent(s);
        const room = await makeRoom(s);
        const j = await s.call('POST', '/join', { body: { code: room.codes[0].code, nick: 'a' } });
        const { createAuth: ca } = require('../lib/auth');
        const auth = ca({ fb: s.fb, redis: s.redis, google: { verify: async () => ({}) }, now: s.now });
        const ok = await auth.checkPass(j.body.pass);
        assert.deepStrictEqual([ok.rid, ok.no, ok.ver], [room.room.rid, 1, 1]);
        const p = `class_rooms/${room.room.rid}/access/now`;
        const acc = s.fb.docs.get(p); acc.seats['1'].ver = 9; s.fb.docs.set(p, acc);
        await assert.rejects(auth.checkPass(j.body.pass), e => e.code === 'pass_revoked');
        await assert.rejects(auth.checkPass('short'), e => e.code === 'pass_required');
        assert.ok(s.redis.keysLike(/^class:pt:/).length >= 1);
        assert.ok(!s.redis.keysLike(/./).some(k => !k.startsWith('class:')), '모든 Redis 키는 class: 접두사');
        void K;
    } finally { s.close(); }
});


// ---- 감사 1차 고친 것 ----
test('감사 F2: 코드 새로 뽑기를 겹쳐 눌러도 살아 있는 코드는 하나뿐', async () => {
    const s = setup();
    try {
        await consent(s);
        const room = await makeRoom(s, 'u1', 2);
        const rid = room.room.rid;
        const rs = await Promise.all([1, 2, 3].map(() => s.call('POST', `/rooms/${rid}/seats/1/reissue`, { teacher: 'u1' })));
        assert.ok(rs.some(r => r.status === 200));
        assert.ok(rs.every(r => r.status === 200 || r.body.error === 'seat_busy'));
        const seat1 = (await Promise.all(s.redis.keysLike(/^class:code:/).map(k => s.redis.get(k)))).filter(v => v.no === 1);
        assert.strictEqual(seat1.length, 1, '1번 코드 색인은 하나');
        assert.strictEqual((await s.call('POST', '/join', { body: { code: room.codes[0].code, nick: 'a' } })).body.error, 'code_wrong');
    } finally { s.close(); }
});

test('감사 F3, F4: 출입증을 만드는 틈에 퇴장이나 번호 넘기기가 끼면 출입증을 무른다', async () => {
    const s = setup();
    try {
        await consent(s);
        const room = await makeRoom(s, 'u1', 2);
        const rid = room.room.rid;
        // 퇴장이 끼는 경우: 출입증을 쓰는 순간 막힘을 건다
        const orig = s.redis.set.bind(s.redis);
        let hook = null;
        s.redis.set = async (k, v, o) => { const r = await orig(k, v, o); if (hook && k.startsWith('class:pt:')) { const h = hook; hook = null; await h(); } return r; };
        hook = () => s.call('POST', `/rooms/${rid}/seats/1/kick`, { teacher: 'u1' });
        let r = await s.call('POST', '/join', { body: { code: room.codes[0].code, nick: 'a' } });
        assert.strictEqual(r.status, 403); assert.strictEqual(r.body.error, 'blocked');
        assert.strictEqual(s.redis.keysLike(/^class:pt:/).length, 0, '물린 출입증은 남지 않음');
        // 번호 넘기기가 끼는 경우
        hook = () => s.call('POST', `/rooms/${rid}/seats/2/reassign`, { teacher: 'u1' });
        r = await s.call('POST', '/join', { body: { code: room.codes[1].code, nick: 'b' } });
        assert.strictEqual(r.body.error, 'code_changed');
        assert.strictEqual(s.redis.keysLike(/^class:pt:/).length, 0);
    } finally { s.close(); }
});

test('감사 F6: 동의 판 번호가 다르면 반 운영(ownRoom)이 막힌다', async () => {
    const s = setup();
    try {
        await consent(s);
        const room = await makeRoom(s);
        const t = s.fb.docs.get('class_teachers/u1'); t.consentVer = 0; s.fb.docs.set('class_teachers/u1', t);
        const r = await s.call('POST', `/rooms/${room.room.rid}/teacher`, { teacher: 'u1' });
        assert.strictEqual(r.status, 403); assert.strictEqual(r.body.error, 'consent_required');
    } finally { s.close(); }
});

test('감사 F9: 틀린 코드를 한꺼번에 보내도 IP 분당 30번을 넘지 못하고, 기기 머리가 없어도 센다', async () => {
    const s = setup();
    try {
        await consent(s);
        await makeRoom(s);
        const rs = await Promise.all(Array.from({ length: 40 }, () => s.call('POST', '/join', { body: { code: 'ZZZZ-ZZZZ' }, ip: '6.6.6.6' })));
        assert.strictEqual(rs.filter(r => r.body.error === 'code_wrong').length, 30);
        assert.strictEqual(rs.filter(r => r.status === 429).length, 10);
    } finally { s.close(); }
});

test('감사 F10: /refresh 는 번호마다 분당 10번, 맞춤 토큰 uid 는 같은 학생이면 늘 같다', async () => {
    const s = setup();
    try {
        await consent(s);
        const room = await makeRoom(s);
        const j = await s.call('POST', '/join', { body: { code: room.codes[0].code, nick: 'a' } });
        for (let i = 0; i < 10; i++) assert.strictEqual((await s.call('POST', '/refresh', { pass: j.body.pass })).status, 200);
        assert.strictEqual((await s.call('POST', '/refresh', { pass: j.body.pass })).status, 429);
        const uids = new Set(s.fb.calls.tokens.filter(t => t.claims.role === 'student').map(t => t.uid));
        assert.strictEqual(uids.size, 1);
        assert.ok([...uids][0].startsWith('cl_') && [...uids][0].length === 23);
    } finally { s.close(); }
});

test('감사 F11: 우리 오류가 아닌 것은 원문을 숨기고, GET /rooms 에는 진행 수업 id 가 붙는다', async () => {
    const { sendErr } = require('../lib/auth');
    let out;
    const res = { status(c) { out = { c }; return this; }, json(b) { out.b = b; } };
    sendErr(res, Object.assign(new Error('Google API POST 409 secret/path'), { status: 409, code: 'aborted' }));
    assert.strictEqual(out.c, 409); assert.strictEqual(out.b.error, 'conflict'); assert.ok(!/Google/.test(out.b.message));
    const s = setup();
    try {
        await consent(s);
        const room = await makeRoom(s);
        let r = await s.call('GET', '/rooms', { teacher: 'u1' });
        assert.strictEqual(r.body.rooms[0].liveLid, '');
        const p = `class_rooms/${room.room.rid}/access/now`;
        const acc = s.fb.docs.get(p); acc.liveLid = 'labcdefghijkl'; s.fb.docs.set(p, acc);
        s.fb.docs.set('class_lessons/labcdefghijkl', { rid: room.room.rid, status: 'live', closeAt: s.now() + 3600000 });
        r = await s.call('GET', '/rooms', { teacher: 'u1' });
        assert.strictEqual(r.body.rooms[0].liveLid, 'labcdefghijkl');
    } finally { s.close(); }
});

test('감사 2차 N1: 자동 닫기가 지난 수업은 반 목록에 liveLid 로 나오지 않고 그 자리에서 닫힌다', async () => {
    const s = setup();
    try {
        await consent(s);
        const room = await makeRoom(s);
        const rid = room.room.rid, p = `class_rooms/${rid}/access/now`;
        const acc = s.fb.docs.get(p); acc.liveLid = 'lexpiredexpir'; s.fb.docs.set(p, acc);
        s.fb.docs.set('class_lessons/lexpiredexpir', { rid, status: 'live', closeAt: s.now() + 1000 });
        s.tick(4 * 3600000);
        let r = await s.call('GET', '/rooms', { teacher: 'u1' });
        assert.strictEqual(r.body.rooms[0].liveLid, '');
        assert.strictEqual(s.fb.docs.get('class_lessons/lexpiredexpir').status, 'ended');
        assert.strictEqual(s.fb.docs.get(p).liveLid, '');
        r = await s.call('POST', '/teacher/session', { teacher: 'u1', body: {} });
        assert.strictEqual(r.body.rooms[0].liveLid, '');
        // 이미 끝난 수업, 없는 수업도 ''
        acc.liveLid = 'lgonegonegone'; s.fb.docs.set(p, acc);
        r = await s.call('GET', '/rooms', { teacher: 'u1' });
        assert.strictEqual(r.body.rooms[0].liveLid, '');
    } finally { s.close(); }
});

test('감사 2차 N7: 같은 교사가 동시에 반을 만들어도 학생 칸 합계 30명을 넘지 않는다', async () => {
    const s = setup();
    try {
        await consent(s);
        const rs = await Promise.all([1, 2, 3].map(i => s.call('POST', '/rooms', { teacher: 'u1', body: { name: '반' + i, seats: 20 } })));
        assert.strictEqual(rs.filter(r => r.status === 201).length, 1, JSON.stringify(rs.map(r => r.status)));
        assert.ok(rs.every(r => r.status === 201 || r.status === 409));
        const total = (await s.call('GET', '/rooms', { teacher: 'u1' })).body.rooms.reduce((a, r) => a + r.seats, 0);
        assert.ok(total <= 30, String(total));
        // 잠금은 끝나면 풀린다: 다음 만들기는 합계 검사로 판정
        const r = await s.call('POST', '/rooms', { teacher: 'u1', body: { name: '반4', seats: 10 } });
        assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    } finally { s.close(); }
});

test('감사 2차 N4: 요청자가 쓴 X-Forwarded-For 는 무시하고 Vercel 의 x-real-ip 만 믿는다', async () => {
    const { clientIp } = require('../lib/rooms');
    const req = h => ({ get: k => h[k.toLowerCase()], socket: { remoteAddress: '10.0.0.9' } });
    assert.strictEqual(clientIp(req({ 'x-forwarded-for': '6.6.6.6, 1.2.3.4', 'x-real-ip': '1.2.3.4' }), { VERCEL: '1' }), '1.2.3.4');
    assert.strictEqual(clientIp(req({ 'x-forwarded-for': '6.6.6.6' }), { VERCEL: '1' }), '10.0.0.9');
    assert.strictEqual(clientIp(req({ 'x-real-ip': '6.6.6.6' }), {}), '10.0.0.9');   // Vercel 밖에서는 머리를 믿지 않음
});

test('감사 2차 N6: /refresh 는 출입증 확인보다 횟수를 먼저 센다(가짜 출입증도 분당 10번에서 429)', async () => {
    const s = setup();
    try {
        let last;
        for (let i = 0; i < 11; i++) last = await s.call('POST', '/refresh', { pass: 'not-a-real-pass' });
        assert.strictEqual(last.status, 429);
        assert.ok(last.headers.get('retry-after'));
    } finally { s.close(); }
});

test('감사 3차 L4: 입장 중 번호 넘기기가 끼어도 새 학생 좌석에 앞 학생 별명이 남지 않는다', async () => {
    const s = setup();
    try {
        await consent(s);
        const room = await makeRoom(s, 'u1', 2);
        const rid = room.room.rid;
        // join 이 권한 문서를 처음 읽은 직후(좌석 쓰기 전)에 번호 넘기기를 끼운다(옛 코드는 여기서 앞 학생 별명을 새 학생 좌석에 썼다)
        const origGet = s.fb.get.bind(s.fb);
        let reads = 0, armed = true;
        s.fb.get = async p => {
            const v = await origGet(p);
            if (armed && p === `class_rooms/${rid}/access/now` && ++reads === 1) {
                armed = false;
                const r = await s.call('POST', `/rooms/${rid}/seats/1/reassign`, { teacher: 'u1' });
                assert.strictEqual(r.status, 200, JSON.stringify(r.body));
            }
            return v;
        };
        const r = await s.call('POST', '/join', { body: { code: room.codes[0].code, nick: '앞학생' } });
        assert.strictEqual(r.status, 409); assert.strictEqual(r.body.error, 'code_changed');
        const seat = await origGet(`class_rooms/${rid}/seats/1`);
        assert.ok(!seat || !seat.nick, '새 학생 좌석에 앞 학생 별명이 없어야 함: ' + JSON.stringify(seat));
        assert.strictEqual(s.redis.keysLike(/^class:pt:/).length, 0, '물린 출입증은 남지 않음');
    } finally { s.close(); }
});
