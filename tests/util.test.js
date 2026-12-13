'use strict';
// 공통 도구: 오류 기록에서 명령 인자 자르기(R4-06), 보이는 글자가 없는 별명과 반 이름 막기(R4-19)
const test = require('node:test');
const assert = require('node:assert');
const U = require('../lib/shared/util');
const { sendErr } = require('../lib/auth');
const server = require('../server');

const UPSTASH = () => Object.assign(new Error('ERR wrong type, command was: ["hset","class:game:l1","p:sabc","{\\"nick\\":\\"별빛\\"}"]'), { code: 'ERR' });
// console.error 로 남긴 글을 모아 본다
async function logged(fn) {
    const old = console.error, out = [];
    console.error = (...a) => out.push(a.map(String).join(' '));
    try { await fn(); } finally { console.error = old; }
    return out.join('\n');
}
const fakeRes = () => ({ headersSent: false, code: 0, body: null, set() { return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });

test('safeErr: Upstash 명령 인자를 잘라 내고 코드와 앞 글만 남긴다', () => {
    const s = U.safeErr(UPSTASH());
    assert.ok(!s.includes('별빛') && !s.includes('sabc') && !s.includes('command was'), s);
    assert.ok(s.includes('ERR') && s.includes('wrong type'), s);
    assert.ok(!U.safeErr(new Error('x Command was: secret')).includes('secret'));
    assert.strictEqual(U.safeErr(null), '');
    assert.ok(U.safeErr(new Error('a'.repeat(500))).length <= 241);
});
test('오류 기록 경로 모두(공통 처리기, sendErr)가 명령 인자를 남기지 않는다', async () => {
    const a = await logged(() => sendErr(fakeRes(), Object.assign(UPSTASH(), { status: 503 })));
    const b = await logged(() => server.errorHandler(UPSTASH(), { method: 'POST', path: '/x' }, fakeRes(), () => {}));
    for (const s of [a, b]) { assert.ok(s.length > 0, '기록은 남는다'); assert.ok(!s.includes('별빛') && !s.includes('command was'), s); }
});
test('보이는 글자가 없는 별명과 반 이름은 빈 글이 된다(점자 빈칸, 결합 부호, 넓은 빈칸)', () => {
    for (const v of ['\u2800\u2800', '\u0301\u0301', '\u3000', '\u3164', '\u200B\u2800', '\u00A0\u2003', '\u180E']) assert.strictEqual(U.str(v, 12), '', JSON.stringify(v));
    assert.strictEqual(U.str('별빛', 12), '별빛');
    assert.strictEqual(U.str(' 6-1 ', 12), '6-1');
    assert.strictEqual(U.str('😀', 12), '😀');
    assert.strictEqual(U.str('a\u2800', 12), 'a\u2800');
});
