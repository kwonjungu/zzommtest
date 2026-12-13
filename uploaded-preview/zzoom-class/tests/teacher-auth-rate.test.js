'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAuth } = require('../lib/auth');
const { K } = require('../lib/shared/redis');
const { sha256 } = require('../lib/shared/util');

function harness({ env = {}, remoteAddress = '198.51.100.24', verifier, redisEval } = {}) {
    const buckets = new Map();
    const redisKeys = [];
    let verifyCalls = 0;
    const redis = {
        eval: async (_script, keys) => {
            redisKeys.push(keys[0]);
            if (redisEval) return redisEval(keys[0]);
            const count = (buckets.get(keys[0]) || 0) + 1;
            buckets.set(keys[0], count);
            return count;
        }
    };
    const google = {
        verify: async token => {
            verifyCalls++;
            if (verifier) return verifier(token);
            return { uid: 'teacher-uid' };
        }
    };
    const auth = createAuth({ fb: {}, redis, google, now: () => 1_800_000_000_000, env });
    function request(headers = {}) {
        const state = { status: 200, headers: {}, body: null, next: false };
        const req = {
            get: name => headers[name.toLowerCase()] || '',
            socket: { remoteAddress }
        };
        const res = {
            set(name, value) { state.headers[name] = value; return this; },
            status(value) { state.status = value; return this; },
            json(value) { state.body = value; return this; }
        };
        const next = () => { state.next = true; };
        return { req, res, next, state };
    }
    return {
        auth, request, redisKeys,
        get verifyCalls() { return verifyCalls; }
    };
}

test('분당 120회 교사 인증은 허용하고 121번째는 verifier 호출 전에 429로 차단한다', async () => {
    const h = harness();
    const middleware = h.auth.teacher();
    for (let i = 0; i < 120; i++) {
        const call = h.request({ authorization: 'Bearer test-id-token' });
        await middleware(call.req, call.res, call.next);
        assert.equal(call.state.next, true, `요청 ${i + 1}은 허용되어야 합니다.`);
    }

    const blocked = h.request({ authorization: 'Bearer test-id-token' });
    await middleware(blocked.req, blocked.res, blocked.next);
    assert.equal(blocked.state.status, 429);
    assert.equal(blocked.state.body.error, 'rate_limited');
    assert.ok(Number(blocked.state.headers['Retry-After']) >= 1);
    assert.equal(h.verifyCalls, 120, '차단된 요청에서는 Google verifier를 부르지 않아야 합니다.');
});

test('Vercel 밖에서는 위조 가능한 X-Forwarded-For 대신 socket 주소를 해시해 제한한다', async () => {
    const socketIp = '198.51.100.24';
    const h = harness({ remoteAddress: socketIp });
    const call = h.request({
        authorization: 'Bearer test-id-token',
        'x-forwarded-for': '203.0.113.66'
    });
    await h.auth.teacher()(call.req, call.res, call.next);

    assert.equal(h.redisKeys.length, 1);
    assert.equal(h.redisKeys[0], K.rl(sha256(socketIp), 'teacher_auth_ip', Math.floor(1_800_000_000_000 / 60_000)));
    assert.ok(!h.redisKeys[0].includes(socketIp));
    assert.ok(!h.redisKeys[0].includes('203.0.113.66'));
});

test('Vercel에서는 신뢰된 x-real-ip를 사용하고 forwarded-for를 제한키로 쓰지 않는다', async () => {
    const h = harness({ env: { VERCEL: '1' }, remoteAddress: '127.0.0.1' });
    const call = h.request({
        authorization: 'Bearer test-id-token',
        'x-real-ip': '198.51.100.70',
        'x-vercel-forwarded-for': '198.51.100.71, 198.51.100.72',
        'x-forwarded-for': '203.0.113.99'
    });
    await h.auth.teacher()(call.req, call.res, call.next);

    assert.equal(h.redisKeys[0], K.rl(sha256('198.51.100.70'), 'teacher_auth_ip', Math.floor(1_800_000_000_000 / 60_000)));
});

test('Redis 제한기 장애는 verifier를 호출하지 않고 일반화된 503으로 닫힌다', async () => {
    const h = harness({ redisEval: async () => { throw new Error('private Redis endpoint detail'); } });
    const call = h.request({ authorization: 'Bearer test-id-token' });
    await h.auth.teacher()(call.req, call.res, call.next);

    assert.equal(call.state.status, 503);
    assert.equal(call.state.body.error, 'auth_rate_store_unavailable');
    assert.doesNotMatch(JSON.stringify(call.state.body), /private Redis endpoint detail/);
    assert.equal(h.verifyCalls, 0);
    assert.equal(call.state.next, false);
});
