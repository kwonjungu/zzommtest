'use strict';
// 퀴즈팀 Q1: Solar 문항 만들기 서버(가짜 fetch)
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { createFakeFb } = require('./fakes/fake-fb');
const { createFakeRedis } = require('./fakes/fake-redis');
const { createFakeAuth } = require('./fakes/fake-auth');
const Q = require('../lib/quiz-gen');
const { CONSENT_VER } = require('../lib/auth');

const RID = 'rabcdefghijk1';
const TEXT = '식물은 뿌리로 물을 흡수한다. 잎에서는 햇빛을 받아 양분을 만드는데 이것을 광합성이라고 한다. 줄기는 물과 양분이 이동하는 통로이다.';
const goodItems = [
    { kind: 'mc4', question: '식물이 물을 흡수하는 곳은?', choices: ['뿌리', '잎', '꽃', '열매'], answer: '뿌리', pairs: null, explain: '뿌리로 물을 흡수해요.', evidence: '식물은 뿌리로 물을 흡수한다.' },
    { kind: 'ox', question: '광합성은 잎에서 일어난다.', choices: null, answer: 'O', pairs: null, explain: '잎에서 양분을 만들어요.', evidence: '잎에서는 햇빛을 받아 양분을 만드는데 이것을 광합성이라고 한다.' },
    { kind: 'short', question: '물과 양분이 이동하는 통로는?', choices: null, answer: '줄기', pairs: null, explain: '줄기가 통로예요.', evidence: '줄기는 물과 양분이 이동하는 통로이다.' },
    { kind: 'mc4', question: '지어낸 문항', choices: ['가', '나', '다', '라'], answer: '가', pairs: null, explain: 'x', evidence: '식물은 하늘을 난다.' },
    { kind: 'mc4', question: '정답이 보기에 없음', choices: ['뿌리', '잎', '꽃', '열매'], answer: '줄기', pairs: null, explain: 'x', evidence: '식물은 뿌리로 물을 흡수한다.' }
];
const okResp = items => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items }) } }], usage: { prompt_tokens: 100, completion_tokens: 50 } }) });
const errResp = (status, code, headers = {}) => ({ ok: false, status, headers: { get: k => headers[k.toLowerCase()] ?? null }, json: async () => ({ error: { code } }) });

async function setup({ env = { UPSTAGE_API_KEY: 'k' }, responses = [okResp(goodItems)], consent = true } = {}) {
    const fb = createFakeFb(), redis = createFakeRedis();
    fb.docs.set(`class_rooms/${RID}`, { name: '6-1', owner: 'u1', seats: 30 });
    fb.docs.set('class_teachers/u1', { name: 'T', consentVer: consent ? CONSENT_VER : 0 });
    const calls = [];
    const fetchImpl = async (url, opt) => { calls.push({ url, body: JSON.parse(opt.body), auth: opt.headers.Authorization }); const r = responses.shift(); if (r instanceof Error) throw r; return r; };
    const app = express();
    app.use('/api', Q.createRouter({ fb, redis, auth: createFakeAuth({ fb }), env, fetchImpl, wait: async () => {} }));
    const srv = app.listen(0);
    const base = `http://127.0.0.1:${srv.address().port}/api`;
    const gen = async (body, teacher = 'u1') => { const r = await fetch(`${base}/rooms/${RID}/quiz/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(teacher ? { 'X-Test-Teacher': teacher } : {}) }, body: JSON.stringify({ confirmed: true, ...body }) }); return { status: r.status, body: await r.json() }; };
    return { fb, redis, calls, gen, close: () => srv.close() };
}

test('근거 문장이 자료에 없거나 정답이 보기에 없는 문항은 버리고, 남은 문항은 교사 확인 필요로 표시', async () => {
    const s = await setup();
    try {
        const r = await s.gen({ text: TEXT, grade: 4 });
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.body.items.length, 3);
        assert.strictEqual(r.body.dropped, 2);
        assert.ok(r.body.items.every(i => i.needsReview === true));
        assert.strictEqual(r.body.model, 'solar-pro-4-260806');
        const req = s.calls[0].body;
        assert.strictEqual(req.model, 'solar-pro-4-260806');
        assert.ok(!/contributor/.test(req.model));
        assert.strictEqual(req.response_format.type, 'json_schema');
        assert.strictEqual(req.response_format.json_schema.strict, true);
        assert.ok(!('reasoning_effort' in req), '추론은 끈다(생략)');
    } finally { s.close(); }
});

test('같은 글, 학년, 종류는 캐시로 다시 부르지 않고, 학년이 다르면 새로 부른다', async () => {
    const s = await setup({ responses: [okResp(goodItems), okResp(goodItems)] });
    try {
        const a = await s.gen({ text: TEXT, grade: 4, kinds: ['ox', 'mc4', 'short'] });
        const b = await s.gen({ text: TEXT, grade: 4, kinds: ['short', 'mc4', 'ox'] });
        assert.strictEqual(a.body.cached, false); assert.strictEqual(b.body.cached, true);
        assert.strictEqual(s.calls.length, 1);
        await s.gen({ text: TEXT, grade: 5, kinds: ['ox', 'mc4', 'short'] });
        assert.strictEqual(s.calls.length, 2);
        assert.ok([...s.redis.data.keys()].every(k => k.startsWith('class:')));
    } finally { s.close(); }
});

test('429 too_many_requests 와 5xx, 504 만 최대 2번 다시 시도', async () => {
    const s = await setup({ responses: [errResp(429, 'too_many_requests'), errResp(503, 'internal_server_error'), okResp(goodItems)] });
    try { const r = await s.gen({ text: TEXT, grade: 3 }); assert.strictEqual(r.status, 200); assert.strictEqual(s.calls.length, 3); } finally { s.close(); }
    const s2 = await setup({ responses: [errResp(504, 'gateway_timeout'), errResp(500, 'x'), errResp(502, 'y'), okResp(goodItems)] });
    try { const r = await s2.gen({ text: TEXT, grade: 3 }); assert.strictEqual(r.status, 502); assert.strictEqual(s2.calls.length, 3); } finally { s2.close(); }
});

test('usage_limit_exceeded, 400, 401 은 다시 시도하지 않는다', async () => {
    const s = await setup({ responses: [errResp(429, 'usage_limit_exceeded')] });
    try { const r = await s.gen({ text: TEXT, grade: 3 }); assert.strictEqual(r.status, 503); assert.strictEqual(r.body.error, 'ai_quota'); assert.strictEqual(s.calls.length, 1); } finally { s.close(); }
    const s2 = await setup({ responses: [errResp(400, 'invalid_request_body')] });
    try { const r = await s2.gen({ text: TEXT, grade: 3 }); assert.strictEqual(r.status, 502); assert.strictEqual(s2.calls.length, 1); } finally { s2.close(); }
    const s3 = await setup({ responses: [errResp(401, 'invalid_api_key')] });
    try { const r = await s3.gen({ text: TEXT, grade: 3 }); assert.strictEqual(r.status, 503); assert.strictEqual(s3.calls.length, 1); } finally { s3.close(); }
});

test('잘린 응답(finish_reason length)은 파싱하지 않는다', async () => {
    const cut = { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ choices: [{ finish_reason: 'length', message: { content: '{"items":[' } }] }) };
    const s = await setup({ responses: [cut] });
    try { const r = await s.gen({ text: TEXT, grade: 3 }); assert.strictEqual(r.status, 502); assert.strictEqual(r.body.error, 'ai_incomplete'); } finally { s.close(); }
});

test('열쇠 없으면 503 no_ai, 동의 없으면 403, 남의 반은 403, 글이 짧거나 학년이 틀리면 400', async () => {
    const s = await setup({ env: {} });
    try {
        assert.strictEqual((await s.gen({ text: TEXT, grade: 3 })).body.error, 'no_ai');
        assert.strictEqual(s.calls.length, 0);
        assert.strictEqual((await s.gen({ text: '짧음', grade: 3 })).status, 400);
        assert.strictEqual((await s.gen({ text: TEXT, grade: 7 })).status, 400);
        assert.strictEqual((await s.gen({ text: TEXT, grade: 3 }, 'u2')).status, 403);
        assert.strictEqual((await s.gen({ text: TEXT, grade: 3 }, null)).status, 401);
    } finally { s.close(); }
    const s2 = await setup({ consent: false });
    try { const r = await s2.gen({ text: TEXT, grade: 3 }); assert.strictEqual(r.status, 403); assert.strictEqual(r.body.error, 'consent_required'); assert.strictEqual(s2.calls.length, 0); } finally { s2.close(); }
});

test('보내기 전에 전화번호, 이메일, 주민번호 꼴을 지운다', async () => {
    const s = await setup();
    try {
        await s.gen({ text: TEXT + ' 연락처 010-1234-5678, a.b@school.kr, 101010-3123456', grade: 4 });
        const sent = s.calls[0].body.messages[1].content;
        assert.ok(!/010-1234-5678|a\.b@school\.kr|101010-3123456/.test(sent));
        assert.strictEqual(Q.scrub('전화 02 123 4567'), '전화 [가림]');
    } finally { s.close(); }
});

test('validateItems: 낱말 짝은 3~5쌍, OX 는 O 또는 X, 보기 중복 거절', () => {
    const v = Q.validateItems([
        { kind: 'pair', question: '짝', choices: null, answer: null, pairs: [{ term: '뿌리', meaning: '물 흡수' }, { term: '잎', meaning: '광합성' }], explain: '', evidence: '식물은 뿌리로 물을 흡수한다.' },
        { kind: 'ox', question: 'q', choices: null, answer: '맞음', pairs: null, explain: '', evidence: '식물은 뿌리로 물을 흡수한다.' },
        { kind: 'mc4', question: 'q', choices: ['뿌리', '뿌리', '잎', '꽃'], answer: '뿌리', pairs: null, explain: '', evidence: '식물은 뿌리로 물을 흡수한다.' },
        { kind: 'ox', question: 'q', choices: null, answer: 'x', pairs: null, explain: '', evidence: '줄기는 물과 양분이 이동하는 통로이다.' }
    ], TEXT);
    assert.deepStrictEqual(v.dropped, ['pairs', 'answer', 'choices']);
    assert.strictEqual(v.items.length, 1); assert.strictEqual(v.items[0].answer, 'X');
});

// ---- 화면 글 뽑기 모듈(public/quiz-extract.js) — 브라우저 밖에서 돌 수 있는 부분 ----
const zlib = require('node:zlib');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const X = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'quiz-extract.js')).href);
function makeZip(files) {   // 시험용 최소 ZIP(deflate)
    const locals = [], centrals = []; let off = 0;
    for (const [name, content] of Object.entries(files)) {
        const nb = Buffer.from(name), raw = Buffer.from(content), data = zlib.deflateRawSync(raw);
        const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
        lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nb.length, 26);
        const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
        ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
        locals.push(lh, nb, data); centrals.push(ch, nb); off += 30 + nb.length + data.length;
    }
    const cd = Buffer.concat(centrals), eo = Buffer.alloc(22);
    eo.writeUInt32LE(0x06054b50, 0); eo.writeUInt16LE(Object.keys(files).length, 8); eo.writeUInt16LE(Object.keys(files).length, 10);
    eo.writeUInt32LE(cd.length, 12); eo.writeUInt32LE(off, 16);
    return Buffer.concat([...locals, cd, eo]);
}
const asFile = (name, buf) => ({ name, size: buf.length, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) });

test('쪽 상태: 20자 미만은 표시만, 글 층 없음과 사진만 OCR 후보, 실패는 OCR 하지 않음', async () => {
    const { classifyPage } = await X();
    assert.deepStrictEqual(classifyPage('').ocrCandidate, true);
    assert.strictEqual(classifyPage('').status, 'empty');
    assert.strictEqual(classifyPage('짧은 글 열 자').status, 'short');
    assert.strictEqual(classifyPage('짧은 글 열 자').ocrCandidate, false);
    assert.strictEqual(classifyPage('이것은 스무 자가 넘는 충분히 긴 수업 자료 문장입니다').status, 'ok');
    assert.strictEqual(classifyPage('', { image: true }).ocrCandidate, true);
    const f = classifyPage('', { failed: '깨짐' });
    assert.strictEqual(f.status, 'failed'); assert.strictEqual(f.ocrCandidate, false);
});

test('HWPX 와 PPTX 에서 문단별 글을 뽑고 XML 이스케이프를 &amp; 마지막에 푼다', async () => {
    const { extractFromFile, buildSourceText, summarize } = await X();
    const sec = '<hs:sec><hp:p><hp:run><hp:t>식물은 뿌리로 물을 흡수한다. 잎에서 광합성을 한다.</hp:t></hp:run></hp:p><hp:p><hp:run><hp:t>A &amp;lt; B &amp; C</hp:t></hp:run></hp:p></hs:sec>';
    const r = await extractFromFile(asFile('a.hwpx', makeZip({ 'mimetype': 'application/hwp+zip', 'Contents/section0.xml': sec })));
    assert.strictEqual(r.kind, 'hwpx');
    assert.match(r.pages[0].text, /뿌리로 물을 흡수한다/);
    assert.match(r.pages[0].text, /A &lt; B & C/);
    const slide1 = '<p:sld><p:txBody><a:p><a:r><a:t>줄기는 뿌리에서 흡수한 물과 잎에서 만든 양분이 이동하는 통로이다</a:t></a:r></a:p></p:txBody></p:sld>';
    const slide2 = '<p:sld><p:pic></p:pic></p:sld>';
    const p = await extractFromFile(asFile('b.pptx', makeZip({ 'ppt/slides/slide10.xml': slide2, 'ppt/slides/slide2.xml': slide1 })));
    assert.deepStrictEqual(p.pages.map(x => x.status), ['ok', 'image']);
    const s = summarize(p.pages);
    assert.deepStrictEqual(s.ocrCandidates, [2]);
    assert.strictEqual(buildSourceText(p.pages), '줄기는 뿌리에서 흡수한 물과 잎에서 만든 양분이 이동하는 통로이다');
});

test('깨진 파일과 모르는 형식은 failed 한 쪽으로 돌려주고 OCR 후보가 아니다', async () => {
    const { extractFromFile } = await X();
    const bad = await extractFromFile(asFile('x.hwpx', Buffer.from('not a zip')));
    assert.strictEqual(bad.pages[0].status, 'failed'); assert.strictEqual(bad.pages[0].ocrCandidate, false); assert.strictEqual(bad.error, 'bad_zip');
    const unk = await extractFromFile(asFile('x.docx', Buffer.from('x')));
    assert.strictEqual(unk.error, 'unsupported');
    const img = await extractFromFile(asFile('page.jpg', Buffer.from('x')));
    assert.strictEqual(img.pages[0].status, 'image'); assert.strictEqual(img.pages[0].ocrCandidate, true);
});

test('T02: 교사가 뽑힌 글을 확인했다는 표시(confirmed)가 없으면 Solar 를 부르지 않고 400', async () => {
    const s = await setup([]);
    try {
        const r = await s.gen({ text: TEXT, grade: 4, confirmed: false });
        assert.strictEqual(r.status, 400); assert.strictEqual(r.body.error, 'confirm_required');
        assert.strictEqual(s.calls.length, 0);
    } finally { s.close(); }
});

test('T02: 문항 만들기 결과를 퀴즈 서버 모양으로 바꾸면 그대로 검사를 통과한다', () => {
    const { validateItems } = require('../lib/quiz-gen');
    const { cleanItem } = require('../lib/quiz');
    const text = '삼각형은 꼭짓점이 3개다. 원은 꼭짓점이 없다. 변은 도형의 선이다. 꼭짓점은 선이 만나는 점이다. 각은 두 변이 벌어진 정도다.';
    const { items } = validateItems([
        { kind: 'mc4', question: '꼭짓점 수', choices: ['1', '2', '3', '4'], answer: '3', pairs: null, explain: '', evidence: '삼각형은 꼭짓점이 3개다' },
        { kind: 'pair', question: '짝', choices: null, answer: null, pairs: [{ term: '변', meaning: '도형의 선' }, { term: '꼭짓점', meaning: '선이 만나는 점' }, { term: '각', meaning: '두 변이 벌어진 정도' }], explain: '', evidence: '변은 도형의 선이다' }
    ], text);
    const a = cleanItem(items[0], 0), b = cleanItem(items[1], 1);
    assert.strictEqual(a.type, 'mc'); assert.strictEqual(a.answer, 2);
    assert.strictEqual(b.type, 'pair'); assert.strictEqual(b.pairs.length, 3);
});

test('T2-L: 생성 캐시 키 이름을 반 색인 class:roomkeys:<rid> 에 남긴다', async () => {
    const s = await setup();
    try {
        const r = await s.gen({ text: TEXT, grade: 4 });
        assert.strictEqual(r.status, 200);
        const idx = await s.redis.hgetall(`class:roomkeys:${RID}`);
        const keys = Object.keys(idx || {});
        assert.ok(keys.length === 1 && keys[0].startsWith(`class:quizgen:${RID}:`), JSON.stringify(idx));
    } finally { s.close(); }
});
