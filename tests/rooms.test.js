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

// 운영(Vercel)처럼 요청자 IP 를 x-real-ip 에서 읽게 한다(감사 2차 N4)
process.env.VERCEL = '1';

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

test('R3-7: 번호를 넘기거나 내보내면 그 번호의 도움 신호도 지운다. 코드만 새로 뽑으면 남는다', async () => {
    const s = setup();
    try {
        await consent(s);
        const rid = (await makeRoom(s)).room.rid, acc = s.fb.docs.get(`class_rooms/${rid}/access/now`), L = 'labcdefghijk1';
        acc.liveLid = L;
        const hand = no => `class_lessons/${L}/hands/${acc.seats[no].sid}`, h = { 1: hand(1), 2: hand(2), 3: hand(3), 4: hand(4) };
        for (const no of [1, 2, 3, 4]) s.fb.docs.set(h[no], { no, at: 1, signal: 'help' });
        for (const [no, op] of [[1, 'reassign'], [2, 'kick'], [3, 'reissue']]) assert.strictEqual((await s.call('POST', `/rooms/${rid}/seats/${no}/${op}`, { teacher: 'u1' })).status, 200);
        assert.deepStrictEqual([1, 2, 3, 4].map(no => s.fb.docs.has(h[no])), [false, false, true, true]);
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
        const j = await s.call('POST', '/join', { body: { code: room.codes[1].code, nick: 'b' } });
        const r = await s.call('DELETE', '/teacher', { teacher: 'u1' });
        assert.strictEqual(r.body.rooms, 1);
        // 감사 F5: 반은 주인을 비우고 정리 대기열에, 동의 기록과 Firebase 인증 기록은 바로 지움
        const R = s.fb.docs.get(`class_rooms/${rid}`);
        assert.strictEqual(R.owner, ''); assert.strictEqual(R.status, 'deleting');
        assert.ok(Object.keys(await s.redis.hgetall('class:purge')).includes(rid));
        assert.ok(!s.fb.docs.has('class_teachers/u1'));
        assert.deepStrictEqual(s.fb.calls.authDeleted, ['u1']);
        assert.strictEqual(s.redis.keysLike(/^class:code:/).length, 0);
        assert.strictEqual((await s.call('POST', '/join', { body: { code: room.codes[0].code, nick: 'a' } })).body.error, 'code_wrong');
        // 이미 들어와 있던 학생 출입증도 바로 끊긴다(ver 올림)
        assert.strictEqual((await s.call('POST', '/refresh', { pass: j.body.pass })).body.error, 'pass_revoked');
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

// ---- L15 같은 학교망(공인 IP 하나)에서 한 반이 동시에 들어올 때 ----
// 저장소 왕복 시간을 흉내 낸다. 왕복이 0 이면 요청이 겹치지 않아 실제 교실에서 나는 문제가 보이지 않는다
function slowRedis(s, ms = 8) {
    const lag = () => new Promise(r => setTimeout(r, ms / 2 + Math.random() * ms));
    for (const k of ['get', 'set', 'eval', 'decr', 'hget']) { const f = s.redis[k]; s.redis[k] = async (...a) => { await lag(); return f(...a); }; }
}
const badKeyCount = s => [...s.redis.data.entries()].filter(([k]) => k.startsWith('class:rl:joinbad:')).reduce((n, [, e]) => n + Number(e.v), 0);
const WRONG = 'ZZZZ-ZZZZ';

test('L15: 같은 IP 에서 30명이 동시에 들어오고 그중 8명이 코드를 한 번 틀려도, 모두 들어오고 아무도 429 를 받지 않는다', async () => {
    const s = setup();
    try {
        await consent(s);
        const { codes, room } = await makeRoom(s, 'u1', 30);
        slowRedis(s);
        const seen = {};
        const go = async (body, dev) => { const r = await s.call('POST', '/join', { body, dev }); seen[r.status] = (seen[r.status] || 0) + 1; return r; };
        const rs = await Promise.all(codes.map(async (c, i) => {
            const dev = 'd' + i;
            if (i < 8) assert.strictEqual((await go({ code: WRONG }, dev)).body.error, 'code_wrong');
            // 화면과 같은 순서: 별명 없이 보내고, 처음이면 별명을 적어 다시
            const first = await go({ code: c.code }, dev);
            assert.strictEqual(first.body.error, 'nick_required', JSON.stringify(first.body));
            return go({ code: c.code, nick: '별' + c.no }, dev);
        }));
        assert.deepStrictEqual(seen, { 404: 8, 409: 30, 200: 30 });
        assert.deepStrictEqual(rs.map(r => r.body.no).sort((a, b) => a - b), codes.map(c => c.no));
        for (const c of codes) assert.strictEqual(s.fb.docs.get(`class_rooms/${room.rid}/seats/${c.no}`).nick, '별' + c.no);
        assert.strictEqual(badKeyCount(s), 8, '맞는 코드는 틀린 횟수에 남지 않는다');
    } finally { s.close(); }
});

test('L15: 세 반 90명이 한꺼번에 눌러도 맞는 코드는 기다렸다 들어오고, 틀린 코드 상한 30번은 그대로 지킨다', async () => {
    const s = setup();
    try {
        const all = [];
        for (const u of ['u1', 'u2', 'u3']) { await consent(s, u); all.push(...(await makeRoom(s, u, 30)).codes); }
        slowRedis(s);
        const ok = await Promise.all(all.map((c, i) => s.call('POST', '/join', { body: { code: c.code, nick: '별' }, dev: 'd' + i })));
        assert.deepStrictEqual([...new Set(ok.map(r => r.status))], [200]);
        // 마구 맞히기: 기기를 바꿔 가며 한꺼번에 45번. 코드를 확인해 주는 것은 30번뿐
        const bad = await Promise.all(Array.from({ length: 45 }, (_, i) => s.call('POST', '/join', { body: { code: WRONG }, dev: 'x' + i })));
        assert.strictEqual(bad.filter(r => r.status === 404).length, 30);
        assert.strictEqual(bad.filter(r => r.status === 429).length, 15);
        // 상한이 찬 뒤에는 맞는 코드도 확인해 주지 않고(맞혔는지 알려 주면 안 된다) 기다리지 않고 바로 답한다
        const t = Date.now(), r = await s.call('POST', '/join', { body: { code: all[0].code }, dev: 'd0' });
        assert.strictEqual(r.status, 429); assert.ok(Number(r.headers.get('retry-after')) >= 1);
        assert.ok(Date.now() - t < 400, '상한이 찼으면 바로 답해야 한다');
        s.tick(60000);
        assert.strictEqual((await s.call('POST', '/join', { body: { code: all[0].code }, dev: 'd0' })).status, 200, '다음 분에는 들어온다');
    } finally { s.close(); }
});

test('L15: 한 학생이 단추를 마구 눌러도 같은 학교망의 다른 학생을 막지 못한다', async () => {
    const s = setup();
    try {
        await consent(s);
        const { codes } = await makeRoom(s, 'u1', 3);
        const rs = [];
        for (let i = 0; i < 45; i++) rs.push((await s.call('POST', '/join', { body: { code: WRONG }, dev: 'masher' })).status);
        assert.strictEqual(rs.filter(x => x === 404).length, 10, '한 기기는 분당 10번만 확인해 준다');
        assert.strictEqual((await s.call('POST', '/join', { body: { code: codes[0].code, nick: '별' }, dev: 'other' })).status, 200);
    } finally { s.close(); }
});
