'use strict';
// 글자 읽기(lib/quiz-ocr.js): 선생님만, 그림만, Upstage Document OCR 로 넘기고 아무것도 저장하지 않는다
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { createFakeFb } = require('./fakes/fake-fb');
const { createFakeRedis } = require('./fakes/fake-redis');
const { createFakeAuth } = require('./fakes/fake-auth');
const O = require('../lib/quiz-ocr');
const { CONSENT_VER } = require('../lib/auth');

const RID = 'rabcdefghijk1';
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]);

async function setup({ status = 200, json = { text: '씨가 싹 트려면 물이 필요합니다.', confidence: 0.9 }, consent = true, key = 'k' } = {}) {
    const fb = createFakeFb(), redis = createFakeRedis(), calls = [];
    fb.docs.set(`class_rooms/${RID}`, { name: '반', owner: 'u1', seats: 30 });
    fb.docs.set('class_teachers/u1', { name: 'T', consentVer: consent ? CONSENT_VER : 0 });
    const fetchImpl = async (url, opt) => { calls.push({ url, form: opt.body, auth: opt.headers.Authorization }); return { ok: status === 200, status, json: async () => json }; };
    const app = express();
    app.use('/api', O.createRouter({ fb, redis, auth: createFakeAuth({ fb }), env: key ? { UPSTAGE_API_KEY: key } : {}, fetchImpl }));
    const srv = app.listen(0), base = `http://127.0.0.1:${srv.address().port}/api`;
    const send = async (buf, teacher = 'u1', type = 'image/jpeg', confirmed = true) => {
        const r = await fetch(`${base}/rooms/${RID}/quiz/ocr`, { method: 'POST', headers: { 'Content-Type': type, ...(confirmed ? { 'X-Class-Confirmed': '1' } : {}), ...(teacher ? { 'X-Test-Teacher': teacher } : {}) }, body: buf });
        return { status: r.status, body: await r.json().catch(() => ({})) };
    };
    return { send, calls, fb, redis, close: () => srv.close() };
}

test('그림 한 장을 Upstage OCR(model=ocr)로 넘겨 글만 돌려주고, 아무것도 저장하지 않는다', async () => {
    const s = await setup();
    try {
        const before = s.fb.docs.size;
        const r = await s.send(JPG);
        assert.strictEqual(r.status, 200); assert.strictEqual(r.body.text, '씨가 싹 트려면 물이 필요합니다.');
        assert.match(s.calls[0].url, /\/document-digitization$/);
        assert.strictEqual(s.calls[0].form.get('model'), 'ocr');
        assert.strictEqual(s.calls[0].form.get('document').type, 'image/jpeg');
        assert.strictEqual(s.fb.docs.size, before);
        assert.strictEqual((await s.send(PNG, 'u1', 'image/png')).status, 200);
    } finally { s.close(); }
});

test('막기: 남의 반, 동의 전, 그림이 아닌 것(머리 글만 그림이어도), 빈 몸, 4MB 넘음, 열쇠 없음, 바깥 오류 원문', async () => {
    let s = await setup();
    try {
        assert.strictEqual((await s.send(JPG, 'u9')).status, 403);
        assert.strictEqual((await s.send(Buffer.from('%PDF-1.7 not image'))).body.error, 'not_image');
        assert.strictEqual((await s.send(Buffer.alloc(0))).status, 400);
        assert.strictEqual((await s.send(Buffer.concat([JPG, Buffer.alloc(O.LIMIT.bytes)]))).status, 413);
        assert.strictEqual(s.calls.length, 0, '막힌 요청은 Upstage 를 부르지 않는다');
    } finally { s.close(); }
    s = await setup({ consent: false }); try { assert.strictEqual((await s.send(JPG)).status, 403); } finally { s.close(); }
    s = await setup({ key: '' }); try { assert.strictEqual((await s.send(JPG)).body.error, 'no_ai'); } finally { s.close(); }
    s = await setup({ status: 400, json: { error: { code: '<script>secret' } } });
    try { const r = await s.send(JPG); assert.strictEqual(r.body.error, 'ocr_failed'); assert.ok(!JSON.stringify(r.body).includes('script')); } finally { s.close(); }
});

test('R4-02: 선생님이 학생 정보가 없는 수업 자료라고 확인한 표시가 없으면 400, Upstage 도 횟수도 건드리지 않는다', async () => {
    const s = await setup();
    try {
        const r = await s.send(JPG, 'u1', 'image/jpeg', false);
        assert.strictEqual(r.status, 400); assert.strictEqual(r.body.error, 'confirm_required');
        assert.strictEqual(s.calls.length, 0);
        assert.deepStrictEqual(s.redis.keysLike(/quizai/), [], '막힌 요청은 횟수를 빼지 않는다');
        assert.strictEqual((await s.send(JPG, 'u1', 'image/jpeg;class-confirmed=1', false)).status, 200, '그림 종류 꼬리표로 확인한 것도 받는다(지금 api.js 는 머리를 못 붙인다)');
        assert.strictEqual((await s.send(JPG, 'u1', 'image/jpeg;class-confirmed=0', false)).status, 400);
    } finally { s.close(); }
});
