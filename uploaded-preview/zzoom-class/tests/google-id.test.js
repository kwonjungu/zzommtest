'use strict';
// 구글 ID 토큰 검증 시험 — 시험용 RSA 열쇠로 직접 서명한 토큰을 쓴다(공개 인증서 fetch 는 주입).
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { createGoogleVerifier } = require('../lib/google-id');

const PROJECT = 'airoom-test';
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
const T0 = 1_800_000_000_000;

function sign(payload, { kid = 'k1', alg = 'RS256', key = privateKey } = {}) {
    const h = Buffer.from(JSON.stringify({ alg, kid, typ: 'JWT' })).toString('base64url');
    const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const s = crypto.sign('RSA-SHA256', Buffer.from(h + '.' + p), key).toString('base64url');
    return `${h}.${p}.${s}`;
}
const good = (o = {}) => ({
    aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, sub: 'uid123', name: '선생님',
    iat: T0 / 1000 - 10, auth_time: T0 / 1000 - 10, exp: T0 / 1000 + 3000,
    firebase: { sign_in_provider: 'google.com' }, ...o
});
function verifier(extra = {}) {
    let fetches = 0;
    const v = createGoogleVerifier({
        projectId: PROJECT, now: () => T0,
        fetchImpl: async () => { fetches++; return { ok: true, headers: { get: () => 'public, max-age=600' }, json: async () => ({ k1: pubPem }) }; },
        testMode: true, // 독립 RSA/JWT 단위시험이며 Firebase Auth 상태 조회는 의도적으로 생략
        ...extra
    });
    return { v, fetches: () => fetches };
}

test('올바른 구글 토큰은 uid 를 돌려준다', async () => {
    const { v } = verifier();
    const r = await v.verify(sign(good()));
    assert.strictEqual(r.uid, 'uid123');
});

test('맞춤 토큰으로 받은 ID 토큰(custom)은 거절한다', async () => {
    const { v } = verifier();
    await assert.rejects(v.verify(sign(good({ firebase: { sign_in_provider: 'custom' } }))), e => e.code === 'not_google');
});

test('다른 프로젝트, 다른 발급처, 만료, 미래 발급은 거절한다', async () => {
    const { v } = verifier();
    await assert.rejects(v.verify(sign(good({ aud: 'other' }))), e => e.code === 'id_token_aud');
    await assert.rejects(v.verify(sign(good({ iss: 'https://evil' }))), e => e.code === 'id_token_iss');
    await assert.rejects(v.verify(sign(good({ exp: T0 / 1000 - 3600 }))), e => e.code === 'id_token_expired');
    await assert.rejects(v.verify(sign(good({ iat: T0 / 1000 + 3600 }))), e => e.code === 'id_token_iat');
    await assert.rejects(v.verify(sign(good({ sub: '' }))), e => e.code === 'id_token_sub');
});

test('다른 열쇠로 서명했거나 alg 가 다르면 거절한다', async () => {
    const { v } = verifier();
    await assert.rejects(v.verify(sign(good(), { key: other.privateKey })), e => e.code === 'id_token_signature');
    await assert.rejects(v.verify(sign(good(), { alg: 'HS256' })), e => e.code === 'id_token_alg');
    await assert.rejects(v.verify('a.b'), e => e.code === 'id_token_invalid');
});

test('모르는 kid 면 인증서를 한 번 더 받고, 그래도 없으면 거절한다', async () => {
    const { v, fetches } = verifier();
    await v.verify(sign(good()));
    assert.strictEqual(fetches(), 1);
    await v.verify(sign(good()));
    assert.strictEqual(fetches(), 1, 'max-age 동안은 다시 받지 않는다');
    await assert.rejects(v.verify(sign(good(), { kid: 'nope' })), e => e.code === 'id_token_kid');
    assert.strictEqual(fetches(), 2);
});

test('감사 F12: 모르는 kid 를 잇달아 보내도 인증서 다시 받기는 60초에 한 번', async () => {
    let t = T0;
    let fetches = 0;
    const v = createGoogleVerifier({
        projectId: PROJECT, now: () => t,
        testMode: true, // 독립 JWT 시험 모드
        fetchImpl: async () => { fetches++; return { ok: true, headers: { get: () => 'public, max-age=600' }, json: async () => ({ k1: pubPem }) }; }
    });
    await v.verify(sign(good()));
    for (let i = 0; i < 20; i++) await assert.rejects(v.verify(sign(good(), { kid: 'fake' + i })), e => e.code === 'id_token_kid');
    assert.strictEqual(fetches, 2, '처음 1번 + 모르는 kid 1번');
    t += 61000;
    await assert.rejects(v.verify(sign(good({ exp: t / 1000 + 3000 }), { kid: 'fake' })), e => e.code === 'id_token_kid');
    assert.strictEqual(fetches, 3, '60초 뒤에는 다시 한 번');
});

function revocationVerifier(lookupAuthUser) {
    return createGoogleVerifier({
        projectId: PROJECT,
        now: () => T0,
        requireRevocation: true,
        lookupAuthUser,
        fetchImpl: async () => ({ ok: true, headers: { get: () => 'public, max-age=600' }, json: async () => ({ k1: pubPem }) })
    });
}

test('운영 모드에서 lookupAuthUser가 없으면 verifier 생성이 실패한다', () => {
    assert.throws(() => createGoogleVerifier({ projectId: PROJECT }), e => e.code === 'auth_lookup_required');
    assert.throws(() => createGoogleVerifier({ projectId: PROJECT, requireRevocation: true }), e => e.code === 'auth_lookup_required');
});

test('폐기된 ID 토큰은 Firebase validSince보다 auth_time이 앞서면 거절한다', async () => {
    let lookedUpUid = '';
    const v = revocationVerifier(async uid => {
        lookedUpUid = uid;
        return { validSince: T0 / 1000 - 5, disabled: false, email: 'must-not-be-returned@example.invalid' };
    });
    await assert.rejects(v.verify(sign(good())), e => e.status === 401 && e.code === 'id_token_revoked');
    assert.equal(lookedUpUid, 'uid123');
});

test('disabled Firebase Auth 사용자는 유효한 서명이어도 거절한다', async () => {
    const v = revocationVerifier(async () => ({ validSince: T0 / 1000 - 30, disabled: true }));
    await assert.rejects(v.verify(sign(good())), e => e.status === 401 && e.code === 'auth_user_disabled');
});

test('Firebase Auth에 없는 사용자는 거절한다', async () => {
    const v = revocationVerifier(async () => null);
    await assert.rejects(v.verify(sign(good())), e => e.status === 401 && e.code === 'auth_user_missing');
});

test('Firebase Auth 조회 장애나 잘못된 상태 응답은 fail-closed 503이다', async () => {
    const down = revocationVerifier(async () => { throw new Error('private backend detail'); });
    await assert.rejects(down.verify(sign(good())), e => e.status === 503 && e.code === 'auth_lookup_unavailable' && !e.message.includes('private backend detail'));
    const invalid = revocationVerifier(async () => ({ disabled: false }));
    await assert.rejects(invalid.verify(sign(good())), e => e.status === 503 && e.code === 'auth_lookup_unavailable');
});

test('유효한 Google 토큰은 enabled 사용자의 validSince 이후일 때만 허용하고 프로필 필드를 반환하지 않는다', async () => {
    let lookedUpUid = '';
    const v = revocationVerifier(async uid => {
        lookedUpUid = uid;
        return { validSince: new Date((T0 / 1000) - 20).toISOString(), disabled: false };
    });
    const result = await v.verify(sign(good({ name: 'profile name', email: 'private@example.invalid', picture: 'https://example.invalid/photo' })));
    assert.equal(lookedUpUid, 'uid123');
    assert.deepEqual(result, { uid: 'uid123', exp: T0 / 1000 + 3000 });
    assert.equal(Object.hasOwn(result, 'name'), false);
    assert.equal(Object.hasOwn(result, 'email'), false);
    assert.equal(Object.hasOwn(result, 'picture'), false);
});
