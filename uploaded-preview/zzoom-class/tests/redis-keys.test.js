'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { K } = require('../lib/shared/redis');

test('K.rl hashes IP, teacher UID, and student seat/device identifiers before composing class:rl keys', () => {
    const identifiers = [
        '203.0.113.91-sentinel-ip',
        'teacher-user-sentinel-uid',
        'room-seat-device-sentinel-r123-s7-device9'
    ];
    for (const id of identifiers) {
        const key = K.rl(id, 'phase0-session', 30001);
        assert.ok(key.startsWith('class:rl:'));
        assert.ok(key.endsWith(':30001'));
        assert.ok(!key.includes(id), `raw identifier leaked in ${key}`);
        assert.strictEqual(key, K.rl(id, 'phase0-session', 30001), 'same id, bucket and window must be stable');
    }
    assert.notStrictEqual(K.rl(identifiers[0], 'phase0-session', 30001), K.rl(identifiers[1], 'phase0-session', 30001));
    assert.notStrictEqual(K.rl(identifiers[1], 'phase0-session', 30001), K.rl(identifiers[2], 'phase0-session', 30001));
});

test('K.rl preserves bucket and time-window portions of the rate-limit key', () => {
    const a = K.rl('sentinel-uid', 'teacher_auth', 1234);
    assert.strictEqual(a, K.rl('sentinel-uid', 'teacher_auth', 1234));
    assert.notStrictEqual(a, K.rl('sentinel-uid', 'join_bad', 1234));
    assert.notStrictEqual(a, K.rl('sentinel-uid', 'teacher_auth', 1235));
    assert.ok(a.startsWith('class:rl:teacher_auth:'));
    assert.ok(a.endsWith(':1234'));
});
