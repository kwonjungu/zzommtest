'use strict';
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { createFakeFb } = require('./fakes/fake-fb');
const { createFakeRedis } = require('./fakes/fake-redis');
const { createFakeAuth } = require('./fakes/fake-auth');
const { createRouter, voteKey } = require('../lib/polls');
const { CONSENT_VER } = require('../lib/rooms');

const RID = 'rabcdefghijkl', LID = 'labcdefghijkl', OTHER_RID = 'rotherroomxxx', OTHER_LID = 'lzzzzzzzzzzzz';

async function setup({ clock = { t: 1_800_000_000_000 } } = {}) {
    const fb = createFakeFb(), redis = createFakeRedis();
    const now = () => clock.t;
    await fb.set(`class_teachers/t1`, { name: '선생님', consentVer: CONSENT_VER });
    await fb.set(`class_rooms/${RID}`, { name: '3반', owner: 't1', seats: 30 });
    await fb.set(`class_lessons/${LID}`, { rid: RID, status: 'live', page: 1, closeAt: clock.t + 3 * 3600000 });
    await fb.set(`class_rooms/${RID}/access/now`, { liveLid: LID, seats: {} });
    await fb.set(`class_rooms/${OTHER_RID}`, { name: '남의 반', owner: 't2', seats: 30 });
    await fb.set(`class_lessons/${OTHER_LID}`, { rid: OTHER_RID, status: 'live', closeAt: clock.t + 3600000 });
    await fb.set(`class_rooms/${OTHER_RID}/access/now`, { liveLid: OTHER_LID, seats: {} });
    const app = express();
    app.use('/api', createRouter({ fb, redis, auth: createFakeAuth({ fb }), now }));
    const srv = app.listen(0);
    const base = `http://127.0.0.1:${srv.address().port}/api`;
    const teacher = (path, body, method = 'POST', uid = 't1') => fetch(base + path, {
        method, headers: { 'Content-Type': 'application/json', 'X-Test-Teacher': uid }, body: method === 'GET' ? undefined : JSON.stringify(body || {})
    });
    const student = (path, body, no = 3, method = 'POST', rid = RID) => fetch(base + path, {
        method, headers: { 'Content-Type': 'application/json', 'X-Test-Student': `${rid}:${no}:s${String(no).padStart(12, '0')}:1` },
        body: method === 'GET' ? undefined : JSON.stringify(body || {})
    });
    return { fb, redis, clock, srv, teacher, student };
}
const mk = async (t, body) => { const r = await t.teacher(`/lessons/${LID}/polls`, body); assert.strictEqual(r.status, 201); return (await r.json()).pid; };

test('선택형 만들기, 답하기, 첫 답만, 공개 전에는 문서에 집계 없음', async () => {
    const t = await setup();
    try {
        const pid = await mk(t, { kind: 'choice', question: '가장 큰 도형은?', options: ['삼각형', '사각형', '원'] });
        let r = await t.student(`/lessons/${LID}/polls/${pid}/answer`, { choice: 1 }, 3);
        assert.strictEqual(r.status, 200);
        const body = await r.json();
        assert.deepStrictEqual(body, { ok: true, accepted: true });   // 집계나 정오 없음
        r = await t.student(`/lessons/${LID}/polls/${pid}/answer`, { choice: 2 }, 3);
        assert.strictEqual(r.status, 409); assert.strictEqual((await r.json()).error, 'already_answered');
        await t.student(`/lessons/${LID}/polls/${pid}/answer`, { choice: 1 }, 4);
        const doc = await t.fb.get(`class_lessons/${LID}/polls/${pid}`);
        assert.strictEqual(doc.shown, false); assert.strictEqual(doc.result, undefined);
        // 원표는 Redis(class:)에만
        const h = await t.redis.hgetall(voteKey(LID, pid));
        assert.ok(voteKey(LID, pid).startsWith('class:'));
        assert.strictEqual(h['c:1'], '2');
        // 교사 집계(공개 전)
        const tl = await (await t.teacher(`/lessons/${LID}/polls/${pid}/tally`, null, 'GET')).json();
        assert.deepStrictEqual(tl.counts, [0, 2, 0]); assert.strictEqual(tl.total, 2);
    } finally { t.srv.close(); }
});

test('공개하면 집계가 문서에 처음 적히고 마감된다, 공개 뒤 답은 거절', async () => {
    const t = await setup();
    try {
        const pid = await mk(t, { kind: 'ox', question: '정사각형은 직사각형이다' });
        await t.student(`/lessons/${LID}/polls/${pid}/answer`, { choice: 0 }, 1);
        await t.student(`/lessons/${LID}/polls/${pid}/answer`, { choice: 1 }, 2);
        const r = await t.teacher(`/lessons/${LID}/polls/${pid}/reveal`, {});
        assert.strictEqual(r.status, 200);
        const doc = await t.fb.get(`class_lessons/${LID}/polls/${pid}`);
        assert.strictEqual(doc.shown, true); assert.strictEqual(doc.status, 'closed');
        assert.deepStrictEqual(doc.result.counts, [1, 1]); assert.strictEqual(doc.result.total, 2);
        const late = await t.student(`/lessons/${LID}/polls/${pid}/answer`, { choice: 0 }, 5);
        assert.strictEqual(late.status, 409); assert.strictEqual((await late.json()).error, 'poll_closed');
    } finally { t.srv.close(); }
});

test('마감만 하면 결과는 아직 숨김, 이후 답 거절', async () => {
    const t = await setup();
    try {
        const pid = await mk(t, { kind: 'ox', question: 'OX' });
        await t.teacher(`/lessons/${LID}/polls/${pid}/close`, {});
        const doc = await t.fb.get(`class_lessons/${LID}/polls/${pid}`);
        assert.strictEqual(doc.status, 'closed'); assert.strictEqual(doc.shown, false); assert.strictEqual(doc.result, undefined);
        const r = await t.student(`/lessons/${LID}/polls/${pid}/answer`, { choice: 0 });
        assert.strictEqual(r.status, 409);
    } finally { t.srv.close(); }
});

test('짧은 답은 30자로 자르고, 공개 때 같은 답을 묶되 누가 냈는지는 담지 않음', async () => {
    const t = await setup();
    try {
        const pid = await mk(t, { kind: 'short', question: '삼각형의 꼭짓점 수는?' });
        await t.student(`/lessons/${LID}/polls/${pid}/answer`, { text: '3개' }, 1);
        await t.student(`/lessons/${LID}/polls/${pid}/answer`, { text: ' 3개 ' }, 2);
        await t.student(`/lessons/${LID}/polls/${pid}/answer`, { text: 'ㄱ'.repeat(50) }, 3);
        const mine = await (await t.student(`/lessons/${LID}/polls/${pid}/mine`, null, 3, 'GET')).json();
        assert.strictEqual(mine.answered, true); assert.strictEqual(mine.text.length, 30);
        await t.teacher(`/lessons/${LID}/polls/${pid}/reveal`, {});
        const doc = await t.fb.get(`class_lessons/${LID}/polls/${pid}`);
        assert.strictEqual(doc.result.total, 3);
        assert.deepStrictEqual(doc.result.answers[0], { text: '3개', count: 2 });
        assert.ok(!JSON.stringify(doc).includes('s000000000001'));   // sid 가 문서에 없음
    } finally { t.srv.close(); }
});

test('잘못된 보기와 빈 답, 잘못된 종류는 400', async () => {
    const t = await setup();
    try {
        let r = await t.teacher(`/lessons/${LID}/polls`, { kind: 'essay', question: 'x' }); assert.strictEqual(r.status, 400);
        r = await t.teacher(`/lessons/${LID}/polls`, { kind: 'choice', question: 'x', options: ['하나'] }); assert.strictEqual(r.status, 400);
        r = await t.teacher(`/lessons/${LID}/polls`, { kind: 'choice', question: 'x', options: ['1', '2', '3', '4', '5', '6', '7'] }); assert.strictEqual(r.status, 400);
        const pid = await mk(t, { kind: 'choice', question: 'q', options: ['a', 'b'] });
        r = await t.student(`/lessons/${LID}/polls/${pid}/answer`, { choice: 5 }); assert.strictEqual(r.status, 400);
        r = await t.student(`/lessons/${LID}/polls/${pid}/answer`, { choice: '1' }); assert.strictEqual(r.status, 400);
    } finally { t.srv.close(); }
});

test('남의 반 교사는 문항을 만들거나 집계를 볼 수 없음, 동의 판 다르면 403', async () => {
    const t = await setup();
    try {
        let r = await t.teacher(`/lessons/${LID}/polls`, { kind: 'ox', question: 'q' }, 'POST', 't2');
        assert.strictEqual(r.status, 403);
        const pid = await mk(t, { kind: 'ox', question: 'q' });
        r = await t.teacher(`/lessons/${LID}/polls/${pid}/tally`, null, 'GET', 't2'); assert.strictEqual(r.status, 403);
        await t.fb.set('class_teachers/t1', { name: '선생님', consentVer: -1 });
        r = await t.teacher(`/lessons/${LID}/polls`, { kind: 'ox', question: 'q' });
        assert.strictEqual(r.status, 403); assert.strictEqual((await r.json()).error, 'consent_required');
    } finally { t.srv.close(); }
});

test('다른 반 학생은 이 수업 문항에 답할 수 없음', async () => {
    const t = await setup();
    try {
        const pid = await mk(t, { kind: 'ox', question: 'q' });
        const r = await t.student(`/lessons/${LID}/polls/${pid}/answer`, { choice: 0 }, 3, 'POST', OTHER_RID);
        assert.strictEqual(r.status, 403);   // 실제 assertLessonWritable: 다른 반 수업은 쓸 수 없음
        assert.strictEqual(await t.redis.hget(voteKey(LID, pid), 'v:s000000000003'), null);
    } finally { t.srv.close(); }
});

test('닫힌 수업과 3시간 자동 닫기 뒤에는 답 거절', async () => {
    const t = await setup();
    try {
        const pid = await mk(t, { kind: 'ox', question: 'q' });
        t.clock.t += 3 * 3600000;
        const r = await t.student(`/lessons/${LID}/polls/${pid}/answer`, { choice: 0 });
        assert.strictEqual(r.status, 409); assert.strictEqual((await r.json()).error, 'lesson_closed');
    } finally { t.srv.close(); }
});

test('같은 학생 분당 20번 넘게 답 요청하면 429', async () => {
    const t = await setup();
    try {
        const pid = await mk(t, { kind: 'ox', question: 'q' });
        let last;
        for (let i = 0; i < 21; i++) last = await t.student(`/lessons/${LID}/polls/${pid}/answer`, { choice: 0 });
        assert.strictEqual(last.status, 429); assert.ok(last.headers.get('retry-after'));
    } finally { t.srv.close(); }
});
