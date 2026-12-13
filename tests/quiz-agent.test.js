'use strict';
// 퀴즈 미니 에이전트(lib/quiz-agent.js): 묻기, 만들고 스스로 다시 풀기, 고치기. Solar 는 가짜 fetch
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { createFakeFb } = require('./fakes/fake-fb');
const { createFakeRedis } = require('./fakes/fake-redis');
const { createFakeAuth } = require('./fakes/fake-auth');
const A = require('../lib/quiz-agent');
const { CONSENT_VER } = require('../lib/auth');

const RID = 'rabcdefghijk1';
const TEXT = '식물은 뿌리로 물을 흡수한다. 잎에서는 햇빛을 받아 양분을 만드는데 이것을 광합성이라고 한다. 줄기는 물과 양분이 이동하는 통로이다.';
const reply = obj => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(obj) } }] }) });
const item = (o = {}) => ({ kind: 'mc4', question: '식물이 물을 흡수하는 곳은?', choices: ['뿌리', '잎', '꽃', '열매'], answer: '뿌리', pairs: null, explain: '뿌리로 물을 흡수해요.', evidence: '식물은 뿌리로 물을 흡수한다.', level: '쉬움', everyday: false, ...o });
const OX = item({ kind: 'ox', question: '광합성은 잎에서 일어난다.', choices: null, answer: 'O', evidence: '잎에서는 햇빛을 받아 양분을 만드는데 이것을 광합성이라고 한다.' });
const SHORT = item({ kind: 'short', question: '물과 양분이 이동하는 통로는?', choices: null, answer: '줄기', evidence: '줄기는 물과 양분이 이동하는 통로이다.' });

async function setup(responses, { consent = true, env = { UPSTAGE_API_KEY: 'k' } } = {}) {
    const fb = createFakeFb(), redis = createFakeRedis(), calls = [];
    fb.docs.set(`class_rooms/${RID}`, { name: '4-1', owner: 'u1', seats: 30 });
    fb.docs.set('class_teachers/u1', { name: 'T', consentVer: consent ? CONSENT_VER : 0 });
    const fetchImpl = async (url, opt) => { calls.push(JSON.parse(opt.body)); const r = responses.shift(); if (!r) throw new Error('응답이 모자람'); return r; };
    const app = express();
    app.use('/api', A.createRouter({ fb, redis, auth: createFakeAuth({ fb }), env, fetchImpl, wait: async () => {} }));
    const srv = app.listen(0), base = `http://127.0.0.1:${srv.address().port}/api`;
    const go = async (body, teacher = 'u1') => {
        const r = await fetch(`${base}/rooms/${RID}/quiz/agent`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(teacher ? { 'X-Test-Teacher': teacher } : {}) }, body: JSON.stringify({ confirmed: true, text: TEXT, grade: 4, ...body }) });
        return { status: r.status, body: await r.json() };
    };
    return { go, calls, redis, close: () => srv.close() };
}
const run = (responses, fn, opt) => async () => { const s = await setup(responses, opt); try { await fn(s); } finally { s.close(); } };

test('묻기: 물음 하나와 누를 답을 주고, 계획을 정리하고, 자료와 대화를 함께 보낸다', run([reply({ say: '식물 자료네요! 언제 쓸 퀴즈인가요?', chips: ['수업 마무리', '단원 평가', '수업 마무리', ''], ready: false, count: 40, kinds: ['ox', 'zz'], level: '쉽게' })], async s => {
    const r = await s.go({ step: 'ask', turns: [] });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.say, '식물 자료네요! 언제 쓸 퀴즈인가요?');
    assert.deepStrictEqual(r.body.chips, ['수업 마무리', '단원 평가'], '같은 답과 빈 답은 빼고');
    assert.deepStrictEqual(r.body.plan, { count: 15, kinds: ['ox'], level: '쉽게' }, '문제 수는 3~15, 없는 종류는 뺀다');
    const sent = s.calls[0];
    assert.strictEqual(sent.response_format.json_schema.name, 'quiz_ask');
    assert.ok(sent.messages.some(m => m.content.includes('뿌리로 물을 흡수')));
}));

test('묻기: 세 번 물었으면 모델이 더 묻겠다고 해도 그만 묻고 만들 준비를 한다. 선생님 말의 연락처는 가린다', run([reply({ say: '하나만 더요?', chips: ['예'], ready: false, count: 5, kinds: ['mc4'], level: '고르게' })], async s => {
    const turns = [{ ask: '언제?', answer: '마무리' }, { ask: '어디?', answer: '광합성 010-1234-5678' }, { ask: '몇?', answer: '5문제' }];
    const r = await s.go({ step: 'ask', turns });
    assert.strictEqual(r.body.ready, true); assert.deepStrictEqual(r.body.chips, []);
    const all = JSON.stringify(s.calls[0].messages);
    assert.ok(!all.includes('010-1234-5678') && all.includes('[가림]'));
}));

test('만들기: 스스로 다시 풀어 답이 다른 문제는 빼고, 정답을 가린 채 풀게 한다', run([
    reply({ items: [item(), OX, SHORT] }),
    reply({ answers: [{ no: 1, answer: '뿌리', sure: true }, { no: 2, answer: 'X', sure: true }, { no: 3, answer: '줄기 ', sure: true }] })
], async s => {
    const r = await s.go({ step: 'make', plan: { count: 3, kinds: ['mc4', 'ox', 'short'], level: '고르게' }, turns: [{ ask: '무엇을?', answer: '광합성을 꼭 넣어 주세요' }] });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.items.map(x => x.kind), ['mc4', 'short'], '다시 풀어 O 와 X 가 갈린 문제는 뺀다');
    assert.match(r.body.say, /1문제는 뺐어요/);
    assert.ok(r.body.items.every(x => x.needsReview === true));
    assert.match(s.calls[0].messages[0].content, /선생님이 부탁한 것[\s\S]*광합성을 꼭/);
    const check = JSON.stringify(s.calls[1].messages);
    assert.strictEqual(s.calls[1].response_format.json_schema.name, 'quiz_check');
    assert.ok(!check.includes('뿌리로 물을 흡수해요') && !check.includes('"answer"'), '풀이와 정답은 보내지 않는다');
}));

test('만들기: 다시 풀기가 실패해도 만든 문제는 남는다. 근거가 자료에 없는 문제는 처음부터 뺀다', run([
    reply({ items: [item(), item({ question: '지어낸 문제', evidence: '식물은 하늘을 난다.' })] }),
    { ok: false, status: 400, headers: { get: () => null }, json: async () => ({ error: { code: 'bad' } }) }
], async s => {
    const r = await s.go({ step: 'make', plan: { count: 5 } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.items.length, 1);
    assert.match(r.body.say, /적게 만들었어요/);
}));

test('고치기: 부탁대로 바꾸고 빼고 더하되, 근거 없는 것과 다시 풀어 틀린 것은 받지 않는다', run([
    reply({ say: '2번을 바꾸고 3번을 뺐어요.', remove: [3, 99], change: [{ no: 2, item: OX }, { no: 1, item: item({ evidence: '지어낸 근거' }) }], add: [SHORT] }),
    reply({ answers: [{ no: 1, answer: 'O', sure: true }, { no: 2, answer: '잎', sure: true }] })
], async s => {
    const items = [item(), item({ question: '두 번째' }), item({ question: '세 번째' })];
    const r = await s.go({ step: 'revise', want: 'OX 문제를 하나 넣어 주세요', items });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.remove, [3], '없는 번호는 뺀다');
    assert.deepStrictEqual(r.body.change.map(c => c.no), [2], '근거가 자료에 없으면 바꾸지 않는다');
    assert.deepStrictEqual(r.body.add, [], '다시 풀어 답이 다른 새 문제는 더하지 않는다');
    assert.match(s.calls[0].messages.at(-1).content, /2\. \(mc4, 쉬움\) 두 번째/);
}));

test('막기: 동의 전, 남의 반, 확인 표시 없음, 이상한 step, 한 시간 횟수 넘김', async () => {
    let s = await setup([], { consent: false });
    try { assert.strictEqual((await s.go({ step: 'ask' })).status, 403); } finally { s.close(); }
    s = await setup([]);
    try {
        assert.strictEqual((await s.go({ step: 'ask' }, 'u9')).status, 403);
        assert.strictEqual((await s.go({ step: 'ask', confirmed: false })).status, 400);
        assert.strictEqual((await s.go({ step: 'zz' })).body.error, 'bad_step');
        assert.strictEqual(s.calls.length, 0, '막힌 요청은 Solar 를 부르지 않는다');
        await s.redis.set(`class:rl:quizai:u1:${Math.floor(Date.now() / 3600000)}`, 80);
        const r = await s.go({ step: 'ask' });
        assert.strictEqual(r.status, 429); assert.strictEqual(r.body.error, 'ai_busy');
    } finally { s.close(); }
});

test('다시 풀기 비교: 짧은 답은 띄어쓰기와 덧붙인 말을 봐주고, 확실하지 않다고 하면 뺀다', () => {
    const items = [SHORT, OX, item(), { kind: 'pair', pairs: [] }];
    assert.deepStrictEqual(A.compareAnswers(items, [{ no: 1, answer: '줄 기예요', sure: true }, { no: 2, answer: 'o', sure: true }, { no: 3, answer: '뿌리', sure: false }]), [2]);
    assert.deepStrictEqual(A.compareAnswers(items, []), [], '답이 없으면 빼지 않는다');
});
