'use strict';
// 줄 B 시험: 동의, 반 만들기, 학생 코드, 입장, 퇴장과 24시간 막힘, 코드 새로 뽑기, 번호 넘기기, 속도 제한
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { createFakeFb } = require('./fakes/fake-fb');
const { createFakeRedis } = require('./fakes/fake-redis');
const { createAuth } = require('../lib/auth');
const { createRouter, CONSENT_VER, roomCodesKey } = require('../lib/rooms');
const { K } = require('../lib/shared/redis');

function setup() {
    let t = 1_800_000_000_000;
    const now = () => t;
    const fb = createFakeFb({ now });
    const redis = createFakeRedis({ now });
    // 시험용 구글 검증: 토큰 문자열이 곧 uid
    const google = { verify: async tok => { if (!tok.startsWith('u')) throw Object.assign(new Error('x'), { status: 401, code: 'id_token_invalid' }); return { uid: tok, name: '' }; } };
    const auth = createAuth({ fb, redis, google, now });
    const app = express();
    app.use('/api', createRouter({ fb, redis, auth, now, env: { CLASS_CODE_SECRET: 'test-secret' } }));
    const srv = app.listen(0);
    const base = `http://127.0.0.1:${srv.address().port}/api`;
    async function call(method, path, { body, teacher, pass, ip = '1.1.1.1', dev } = {}) {
        const headers = { 'Content-Type': 'application/json', 'X-Forwarded-For': ip };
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
        const r = await s.call('DELETE', '/teacher', { teacher: 'u1' });
        assert.strictEqual(r.body.rooms, 1);
        assert.ok(![...s.fb.docs.keys()].some(k => k.includes(rid) || k.startsWith('class_teachers/u1')));
        assert.strictEqual(s.redis.keysLike(/^class:code:/).length, 0);
        assert.strictEqual((await s.call('POST', '/join', { body: { code: room.codes[0].code, nick: 'a' } })).body.error, 'code_wrong');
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
