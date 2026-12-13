'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createGcp } = require('../lib/shared/gcp');
const { createFbFromEnv } = require('../lib/shared/fb');
const { createVerifierForFb } = require('../server');

const PROJECT = 'isolated-adapter-test';
const UID = 'unit-test-user-only';
const serviceAccount = () => ({
    project_id: PROJECT,
    client_email: 'unit-test@example.invalid',
    private_key: crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' })
});
const response = (status, body) => ({
    status,
    ok: status >= 200 && status < 300,
    async json() { return body; },
    async text() { return JSON.stringify(body); }
});

function fakeGcpFetch(accountResponse, calls = []) {
    return async (url, options = {}) => {
        calls.push({ url, options });
        if (url === 'https://oauth2.googleapis.com/token') return response(200, { access_token: 'test-access-token', expires_in: 3600 });
        return accountResponse;
    };
}

test('GCP getAuthUser uses accounts:lookup and returns only validSince and disabled', async () => {
    const calls = [];
    const gcp = createGcp({
        serviceAccount: serviceAccount(),
        fetchImpl: fakeGcpFetch(response(200, { users: [{ localId: UID, validSince: '1700000000', disabled: true, email: 'ignored@example.invalid', displayName: 'ignored' }] }), calls)
    });
    const user = await gcp.getAuthUser(UID);
    assert.deepStrictEqual(user, { validSince: '1700000000', disabled: true });
    const lookup = calls.find(call => call.url.includes('/accounts:lookup'));
    assert.ok(lookup);
    assert.strictEqual(lookup.url, `https://identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:lookup`);
    assert.strictEqual(lookup.options.method, 'POST');
    assert.strictEqual(JSON.parse(lookup.options.body).localId[0], UID);
    assert.strictEqual(lookup.options.headers.Authorization, 'Bearer test-access-token');
});

test('GCP getAuthUser returns null for missing users and omits all profile fields', async () => {
    const missing = createGcp({ serviceAccount: serviceAccount(), fetchImpl: fakeGcpFetch(response(200, { users: [] })) });
    assert.strictEqual(await missing.getAuthUser(UID), null);

    const noOptionalFields = createGcp({ serviceAccount: serviceAccount(), fetchImpl: fakeGcpFetch(response(200, { users: [{ localId: UID, email: 'ignored@example.invalid' }] })) });
    assert.deepStrictEqual(await noOptionalFields.getAuthUser(UID), { validSince: '', disabled: false });
});

test('GCP getAuthUser maps permission and network failures to sanitized 503 errors', async () => {
    const denied = createGcp({ serviceAccount: serviceAccount(), fetchImpl: fakeGcpFetch(response(403, { error: { status: 'PERMISSION_DENIED', message: 'private details' } })) });
    await assert.rejects(denied.getAuthUser(UID), error => error.status === 503 && error.code === 'auth_lookup' && !error.message.includes('private details'));

    const network = createGcp({
        serviceAccount: serviceAccount(),
        fetchImpl: async url => {
            if (url === 'https://oauth2.googleapis.com/token') return response(200, { access_token: 'test-access-token', expires_in: 3600 });
            throw new Error('private network details');
        }
    });
    await assert.rejects(network.getAuthUser(UID), error => error.status === 503 && error.code === 'auth_lookup' && !error.message.includes('private network details'));
});

test('Firebase adapter delegates getAuthUser without exposing profile data', async () => {
    let configured;
    const fb = createFbFromEnv({ FIREBASE_SERVICE_ACCOUNT: JSON.stringify(serviceAccount()) }, {
        createGcpImpl: options => {
            configured = options;
            return { getAuthUser: async uid => uid === UID ? { validSince: '1700000000', disabled: false } : null };
        }
    });
    assert.deepStrictEqual(await fb.getAuthUser(UID), { validSince: '1700000000', disabled: false });
    assert.strictEqual(configured.databaseId, 'zzoom');
});

test('server configures Google verifier with server-side account lookup and revocation checks', async () => {
    let options;
    const fakeFb = { getAuthUser: async uid => ({ validSince: uid, disabled: false }) };
    const verifier = createVerifierForFb({
        projectId: PROJECT,
        fb: fakeFb,
        createGoogleVerifier: value => { options = value; return { verify() {} }; }
    });
    assert.strictEqual(typeof verifier.verify, 'function');
    assert.strictEqual(options.projectId, PROJECT);
    assert.strictEqual(options.requireRevocation, true);
    assert.deepStrictEqual(await options.lookupAuthUser(UID), { validSince: UID, disabled: false });
});
