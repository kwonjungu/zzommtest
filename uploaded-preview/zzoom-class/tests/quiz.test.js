'use strict';
// 퀴즈팀 줄 Q2: 원본, 배포 회차 고정, 각자 풀기, 실시간, 재전송, 퇴장과 닫힌 수업(시험표 Q01-laneD, Q02-laneB)
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { createFakeFb } = require('./fakes/fake-fb');
const { createFakeRedis } = require('./fakes/fake-redis');
const { createFakeAuth } = require('./fakes/fake-auth');
const { createRouter, keyKey, ballotKey } = require('../lib/quiz');
const { K } = require('../lib/shared/redis');
const { assertLessonWritable, AUTO_CLOSE_MS } = require('../lib/lessons');

const RID = 'rabcdefghijk1', RID2 = 'rzzzzzzzzzzz2', LID = 'labcdefghijk1';
const S3 = 'sabcdefghij03', S4 = 'sabcdefghij04', S5 = 'sabcdefghij05';
const ITEMS = [
    { type: 'mc', q: '삼각형의 꼭짓점은 몇 개?', choices: ['2', '3', '4'], answer: 1, explain: '꼭짓점은 3개', evidence: '삼각형은 꼭짓점이 3개', checked: true },
    { type: 'ox', q: '정사각형은 네 변이 같다', answer: 'O', explain: '네 변이 같다', evidence: '정사각형은 네 변의 길이가 같다', checked: true },
    { type: 'short', q: '변이 다섯 개인 도형', answer: ['오각형'], explain: '', evidence: '변이 다섯 개면 오각형', checked: true }
];

async function setup() {
    let t = Date.UTC(2026, 11, 14, 0, 0, 0);
    const clock = { now: () => t, add: ms => { t += ms; } };
    const fb = createFakeFb({ now: clock.now }), redis = createFakeRedis();
    fb.docs.set(`class_rooms/${RID}`, { name: '6-1', owner: 'u1', seats: 30 });
    fb.docs.set(`class_rooms/${RID2}`, { name: '6-2', owner: 'u2', seats: 30 });
    fb.docs.set(`class_rooms/${RID}/seats/3`, { nick: '토끼' });
    fb.docs.set(`class_rooms/${RID}/seats/4`, { nick: '거북' });
    fb.docs.set(`class_rooms/${RID}/access/now`, { liveLid: LID, seats: { 3: { ver: 1, sid: S3 }, 4: { ver: 1, sid: S4 } } });
    fb.docs.set(`class_lessons/${LID}`, { rid: RID, status: 'live', page: 1, openedAt: t, closeAt: t + AUTO_CLOSE_MS });
    const app = express();
    app.use('/api', createRouter({ fb, redis, auth: createFakeAuth({ fb }), lessonGuard: assertLessonWritable, now: clock.now }));
    const srv = app.listen(0);
    const base = `http://127.0.0.1:${srv.address().port}/api`;
    const call = async (method, path, body, who) => {
        const h = { 'Content-Type': 'application/json' };
        if (who && who.t) h['X-Test-Teacher'] = who.t;
        if (who && who.s) h['X-Test-Student'] = who.s;
        const r = await fetch(base + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
        const text = await r.text();
        let parsed = null; try { parsed = text ? JSON.parse(text) : null; } catch { /* Express 기본 오류 응답은 HTML */ }
        return { status: r.status, body: parsed, raw: text };
    };
    return { fb, redis, clock, call, close: () => srv.close() };
}
const T1 = { t: 'u1' }, T2 = { t: 'u2' };
const st = (no, sid, rid = RID, ver = 1) => ({ s: `${rid}:${no}:${sid}:${ver}` });
const quizP = (qid) => `class_rooms/${RID}/quizzes/${qid}`;

test('rate 제한은 초 단위 창을 유지하고 교사 UID를 Redis 키에 노출하지 않는다', async () => {
    const c = await setup();
    try {
        const path = `/rooms/${RID}/quizzes`;
        const window = Math.floor(c.clock.now() / 1000);
        const rateKey = K.rl('u1', 'quizT', window);
        for (let i = 0; i < 10; i++) assert.strictEqual((await c.call('POST', path, { items: [ITEMS[0]] }, T1)).status, 201);
        const limited = await c.call('POST', path, { items: [ITEMS[0]] }, T1);
        assert.strictEqual(limited.status, 429);
        assert.strictEqual(limited.body.error, 'rate_limited');
        assert.strictEqual(c.redis.data.get(rateKey).v, '11');
        const rateKeys = c.redis.keysLike(/^class:rl:/);
        assert.ok(rateKeys.includes(rateKey));
        assert.ok(rateKeys.every(key => !key.includes('u1')));

        c.clock.add(1000);
        assert.strictEqual((await c.call('POST', path, { items: [ITEMS[0]] }, T1)).status, 201);
        assert.strictEqual(c.redis.data.get(K.rl('u1', 'quizT', Math.floor(c.clock.now() / 1000))).v, '1');
    } finally { c.close(); }
});

async function makeQuiz(c, items = ITEMS) {
    const r = await c.call('POST', `/rooms/${RID}/quizzes`, { title: '도형', items }, T1);
    assert.strictEqual(r.status, 201, r.raw);
    return r.body.qid;
}
async function selfRun(c, qid, closeIn = 3600000) {
    const r = await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs`, { mode: 'self', closeAt: c.clock.now() + closeIn }, T1);
    assert.strictEqual(r.status, 201, r.raw);
    return r.body.runId;
}

test('원본은 반 주인 교사만 만들고, 다른 교사는 403', async () => {
    const c = await setup();
    try {
        assert.strictEqual((await c.call('POST', `/rooms/${RID}/quizzes`, { items: ITEMS }, T2)).status, 403);
        assert.strictEqual((await c.call('POST', `/rooms/${RID}/quizzes`, { items: ITEMS }, st(3, S3))).status, 401);
        const qid = await makeQuiz(c);
        assert.strictEqual(c.fb.docs.get(quizP(qid)).items[0].answer, 1);
    } finally { c.close(); }
});

test('Q-T24: 확인하지 않은 문항이 있으면 배포 잠금, 낱말 짝은 회차로 못 냄', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c, [{ ...ITEMS[0], checked: false }]);
        const r = await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs`, { mode: 'self', closeAt: c.clock.now() + 60000 }, T1);
        assert.strictEqual(r.status, 409); assert.strictEqual(r.body.error, 'unchecked_items');
        const q2 = await makeQuiz(c, [{ type: 'pair', q: '꼭짓점', answer: '선이 만나는 점', checked: true }]);
        assert.strictEqual((await c.call('POST', `/rooms/${RID}/quizzes/${q2}/runs`, { mode: 'self', closeAt: c.clock.now() + 60000 }, T1)).body.error, 'pair_not_runnable');
    } finally { c.close(); }
});

test('Q2-01, Q2-06, Q-T01: 배포 때 회차 문서에는 정답이 없고 정답 키는 class:quiz: 로 고정', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await selfRun(c, qid);
        const run = c.fb.docs.get(`${quizP(qid)}/runs/${runId}`);
        assert.ok(!JSON.stringify(run).includes('answer'));
        assert.ok(!JSON.stringify(run).includes('꼭짓점은 3개'));   // 해설도 없음
        const key = JSON.parse(c.redis.data.get(keyKey(RID, qid, runId)).v);
        assert.strictEqual(key.items[0].answer, 1);
        const registered = c.redis.data.get(K.roomKeys(RID)).v;
        assert.strictEqual(registered.get(keyKey(RID, qid, runId)), '1');
        for (let i = 0; i < ITEMS.length; i++) assert.strictEqual(registered.get(ballotKey(RID, qid, runId, i)), '1');
        assert.ok(c.redis.keysLike(/./).every(k => k.startsWith('class:')));
    } finally { c.close(); }
});

test('키 색인 등록에 실패하면 회차용 정답 및 원표 키를 만들지 않는다', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c);
        c.redis.failNext('hset');
        const r = await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs`, { mode: 'self', closeAt: c.clock.now() + 60000 }, T1);
        assert.strictEqual(r.status, 500);
        assert.ok([...c.redis.data.keys()].every(k => !k.startsWith(`class:quiz:${RID}:${qid}:`)));
        assert.ok(![...c.fb.docs.keys()].some(k => k.startsWith(`${quizP(qid)}/runs/`)));
    } finally { c.close(); }
});

test('Q2-02, Q2-03, Q-T26: 진행 중 원본 수정은 그 회차 채점을 안 바꾸고 다음 회차부터 쓰인다', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), run1 = await selfRun(c, qid);
        const fixed = ITEMS.map((it, i) => i === 0 ? { ...it, answer: 2 } : it);
        assert.strictEqual((await c.call('PUT', `/rooms/${RID}/quizzes/${qid}`, { items: fixed }, T1)).status, 200);
        const run2 = await selfRun(c, qid);
        const a1 = await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${run1}/answer`, { idx: 0, answer: 1, reqId: 'req-0001' }, st(3, S3));
        assert.strictEqual(a1.body.correct, true);   // run1 은 옛 정답(1)
        const a2 = await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${run2}/answer`, { idx: 0, answer: 2, reqId: 'req-0002' }, st(3, S3));
        assert.strictEqual(a2.body.correct, true);   // run2 는 고친 정답(2)
    } finally { c.close(); }
});

test('Q2-07, Q2-09, Q-T06: 각자 풀기 마감 전 응답에는 정오만, 정답과 해설 없음', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await selfRun(c, qid);
        const r = await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/answer`, { idx: 0, answer: 0, reqId: 'req-wrong1' }, st(3, S3));
        assert.strictEqual(r.status, 200);
        assert.deepStrictEqual(Object.keys(r.body).sort(), ['accepted', 'again', 'correct']);
        assert.strictEqual(r.body.correct, false);
        const res = c.fb.docs.get(`${quizP(qid)}/runs/${runId}/students/${S3}`);
        assert.ok(!JSON.stringify(res).includes('explain'));
        assert.strictEqual(res.score, 0);
        // 마감 전 sync 는 409(정답 공개 안 함)
        assert.strictEqual((await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/sync`, {}, st(3, S3))).status, 409);
    } finally { c.close(); }
});

test('Q2-10, Q2-11: 마감 뒤에만 정답과 해설 공개, 마감 뒤 답은 409', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await selfRun(c, qid, 60000);
        await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/answer`, { idx: 1, answer: 'O', reqId: 'req-late01' }, st(3, S3));
        c.clock.add(60001);
        const late = await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/answer`, { idx: 2, answer: '오각형', reqId: 'req-late02' }, st(3, S3));
        assert.strictEqual(late.status, 409); assert.strictEqual(late.body.error, 'closed');
        assert.strictEqual((await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/sync`, {}, st(4, S4))).status, 200);
        const run = c.fb.docs.get(`${quizP(qid)}/runs/${runId}`);
        assert.strictEqual(run.status, 'closed');
        assert.strictEqual(run.reveal[0].answer, 1);
        assert.strictEqual(run.reveal[0].explain, '꼭짓점은 3개');
        assert.strictEqual(c.fb.docs.get(`${quizP(qid)}/runs/${runId}/students/${S3}`).answers[1].ok, true);   // 채점은 제출 때 그대로
    } finally { c.close(); }
});

test('Q2-12, Q2-13, Q2-14, Q2-15, Q2-16: 첫 답만, 같은 요청 재전송은 처음 결과, 같은 식별자 다른 답은 409', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await selfRun(c, qid, 60000);
        const path = `/rooms/${RID}/quizzes/${qid}/runs/${runId}/answer`;
        const first = await c.call('POST', path, { idx: 0, answer: 1, reqId: 'r1-aaaaa' }, st(3, S3));
        assert.deepStrictEqual([first.body.correct, first.body.again], [true, false]);
        c.clock.add(1000);
        const again = await c.call('POST', path, { idx: 0, answer: 1, reqId: 'r1-aaaaa' }, st(3, S3));
        assert.strictEqual(again.status, 200); assert.deepStrictEqual([again.body.correct, again.body.again], [true, true]);
        assert.strictEqual((await c.call('POST', path, { idx: 0, answer: 2, reqId: 'r1-aaaaa' }, st(3, S3))).body.error, 'already_answered');
        assert.strictEqual((await c.call('POST', path, { idx: 0, answer: 2, reqId: 'r2-bbbbb' }, st(3, S3))).body.error, 'already_answered');
        const v = c.redis.data.get(ballotKey(RID, qid, runId, 0)).v.get('s:' + S3);
        assert.ok(v.startsWith('r1-aaaaa|'));
        c.clock.add(60000);   // 마감 뒤 같은 요청 재전송도 처음 결과(Q2-16)
        const after = await c.call('POST', path, { idx: 0, answer: 1, reqId: 'r1-aaaaa' }, st(3, S3));
        assert.strictEqual(after.status, 200); assert.strictEqual(after.body.again, true);
    } finally { c.close(); }
});

test('Q-T12: 두 창 동시 제출은 하나만 받음', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await selfRun(c, qid);
        const path = `/rooms/${RID}/quizzes/${qid}/runs/${runId}/answer`;
        const rs = await Promise.all([1, 2, 0].map((a, i) => c.call('POST', path, { idx: 0, answer: a, reqId: 'rq-par-' + i }, st(3, S3))));
        assert.strictEqual(rs.filter(r => r.status === 200).length, 1);
        assert.strictEqual(rs.filter(r => r.body.error === 'already_answered').length, 2);
    } finally { c.close(); }
});

test('Q2-04, Q-T08: 다른 반 학생은 403, 결과 문서는 sid 마다 따로', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await selfRun(c, qid);
        const r = await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/answer`, { idx: 0, answer: 1, reqId: 'rq-other1' }, st(3, S3, RID2));
        assert.strictEqual(r.status, 403);
        await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/answer`, { idx: 0, answer: 1, reqId: 'rq-sid333' }, st(3, S3));
        await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/answer`, { idx: 0, answer: 0, reqId: 'rq-sid444' }, st(4, S4));
        assert.strictEqual(c.fb.docs.get(`${quizP(qid)}/runs/${runId}/students/${S3}`).score, 1);
        assert.strictEqual(c.fb.docs.get(`${quizP(qid)}/runs/${runId}/students/${S4}`).score, 0);
    } finally { c.close(); }
});

test('Q2-05, Q-T22: 정답 키가 사라지면 503 과 회차 멈춤', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await selfRun(c, qid);
        await c.redis.del(keyKey(RID, qid, runId));
        const r = await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/answer`, { idx: 0, answer: 1, reqId: 'rq-lost01' }, st(3, S3));
        assert.strictEqual(r.status, 503); assert.strictEqual(r.body.error, 'quiz_key_lost');
        assert.strictEqual(c.fb.docs.get(`${quizP(qid)}/runs/${runId}`).status, 'halted');
    } finally { c.close(); }
});

async function liveRun(c, qid, seconds = 30) {
    const r = await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs`, { mode: 'live', lid: LID, seconds }, T1);
    assert.strictEqual(r.status, 201, r.raw);
    return r.body.runId;
}

test('실시간 Q-T03, Q-T04, Q-T10, D-Q03-2: 진행 중 문서에 정답 없음, 마감 전 응답은 접수만, 마감 뒤 정답과 별명 순위', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await liveRun(c, qid, 30);
        const registered = c.redis.data.get(K.roomKeys(RID)).v;
        assert.strictEqual(registered.get(keyKey(RID, qid, runId)), '1');
        for (let i = 0; i < ITEMS.length; i++) assert.strictEqual(registered.get(ballotKey(RID, qid, runId, i)), '1');
        const n0 = await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/next`, {}, T1);
        assert.strictEqual(n0.body.idx, 0);
        let live = c.fb.docs.get(`class_lessons/${LID}/quiz/live`);
        assert.ok(!('answer' in live) && !JSON.stringify(live).includes('꼭짓점은 3개'));
        const path = `/rooms/${RID}/quizzes/${qid}/runs/${runId}/answer`;
        c.clock.add(2000);   // 빠른 구간
        const a = await c.call('POST', path, { idx: 0, answer: 1, reqId: 'lv-s3-001' }, st(3, S3));
        assert.deepStrictEqual(a.body, { accepted: true, again: false });   // 정오 없음
        c.clock.add(20000);   // 마지막 구간
        await c.call('POST', path, { idx: 0, answer: 1, reqId: 'lv-s4-001' }, st(4, S4));
        assert.strictEqual((await c.call('POST', path, { idx: 1, answer: 'O', reqId: 'lv-s3-002' }, st(3, S3))).body.error, 'not_current');
        await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/reveal`, {}, T1);
        live = c.fb.docs.get(`class_lessons/${LID}/quiz/live`);
        assert.strictEqual(live.answer, 1);
        assert.deepStrictEqual(live.ranking, [{ nick: '토끼', score: 1300 }, { nick: '거북', score: 1000 }]);
        assert.ok(!JSON.stringify(live.ranking).includes('sabcdefghij'));   // sid 없음
    } finally { c.close(); }
});

test('Q-T14, Q-T15: 문항 마감 뒤와 교사가 넘긴 뒤 도착한 답은 409', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await liveRun(c, qid, 10);
        await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/next`, {}, T1);
        const path = `/rooms/${RID}/quizzes/${qid}/runs/${runId}/answer`;
        c.clock.add(10050);
        assert.strictEqual((await c.call('POST', path, { idx: 0, answer: 1, reqId: 'lv-late01' }, st(3, S3))).body.error, 'closed');
        await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/next`, {}, T1);   // 문항 1 시작
        c.clock.add(1000);
        await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/reveal`, {}, T1);   // 교사가 일찍 마감
        const r = await c.call('POST', path, { idx: 1, answer: 'O', reqId: 'lv-late02' }, st(4, S4));
        assert.strictEqual(r.status, 409); assert.strictEqual(r.body.error, 'closed');
    } finally { c.close(); }
});

test('Q-T21: 진행 중 원표가 사라지면 그 문항만 무효', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await liveRun(c, qid, 30);
        await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/next`, {}, T1);
        await c.redis.del(ballotKey(RID, qid, runId, 0));
        await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/reveal`, {}, T1);
        assert.strictEqual(c.fb.docs.get(`class_lessons/${LID}/quiz/live`).voided, true);
        const n = await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/next`, {}, T1);
        assert.strictEqual(n.body.idx, 1);   // 다음 문항은 계속
    } finally { c.close(); }
});

test('Q-T28: 배포 뒤 문항 무효로 하면 점수와 순위 다시 셈', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await liveRun(c, qid, 30);
        const path = `/rooms/${RID}/quizzes/${qid}/runs/${runId}/answer`;
        await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/next`, {}, T1);
        await c.call('POST', path, { idx: 0, answer: 1, reqId: 'lv-v-0001' }, st(3, S3));
        await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/reveal`, {}, T1);
        assert.ok(c.fb.docs.get(`${quizP(qid)}/runs/${runId}/students/${S3}`).score > 0);
        await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/void`, { idx: 0 }, T1);
        assert.strictEqual(c.fb.docs.get(`${quizP(qid)}/runs/${runId}/students/${S3}`).score, 0);
        assert.strictEqual(c.fb.docs.get(`class_lessons/${LID}/quiz/live`).ranking[0].score, 0);
    } finally { c.close(); }
});

test('Q-T31, Q-T32: 수업을 손으로 닫거나 3시간이 지나면 실시간 답 거절', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await liveRun(c, qid, 60);
        await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/next`, {}, T1);
        const path = `/rooms/${RID}/quizzes/${qid}/runs/${runId}/answer`;
        c.fb.docs.set(`class_rooms/${RID}/access/now`, { ...c.fb.docs.get(`class_rooms/${RID}/access/now`), liveLid: '' });   // 손으로 닫음
        assert.strictEqual((await c.call('POST', path, { idx: 0, answer: 1, reqId: 'lv-cl-001' }, st(3, S3))).body.error, 'lesson_closed');
        c.fb.docs.set(`class_rooms/${RID}/access/now`, { ...c.fb.docs.get(`class_rooms/${RID}/access/now`), liveLid: LID });
        c.clock.add(AUTO_CLOSE_MS + 1000);
        assert.strictEqual((await c.call('POST', path, { idx: 0, answer: 1, reqId: 'lv-cl-002' }, st(3, S3))).body.error, 'lesson_closed');
    } finally { c.close(); }
});

test('Q-T09: 번호를 넘겨 sid 가 바뀌면 새 학생은 새 결과 문서를 쓰고 옛 결과는 그대로', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await selfRun(c, qid);
        const path = `/rooms/${RID}/quizzes/${qid}/runs/${runId}/answer`;
        await c.call('POST', path, { idx: 0, answer: 1, reqId: 'rq-old-03' }, st(3, S3));
        const r = await c.call('POST', path, { idx: 0, answer: 0, reqId: 'rq-new-03' }, st(3, S5, RID, 2));
        assert.strictEqual(r.status, 200);   // 새 sid 는 새 원표 칸
        assert.strictEqual(c.fb.docs.get(`${quizP(qid)}/runs/${runId}/students/${S3}`).score, 1);
        assert.strictEqual(c.fb.docs.get(`${quizP(qid)}/runs/${runId}/students/${S5}`).score, 0);
    } finally { c.close(); }
});

test('마지막 문항 다음은 회차 끝, 각자 풀기 교사 일찍 마감은 남은 원표도 닫음', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await liveRun(c, qid, 10);
        for (let i = 0; i < 3; i++) await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/next`, {}, T1);
        const end = await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/next`, {}, T1);
        assert.strictEqual(end.body.finished, true);
        const q2 = await makeQuiz(c), r2 = await selfRun(c, q2);
        await c.call('POST', `/rooms/${RID}/quizzes/${q2}/runs/${r2}/reveal`, {}, T1);
        assert.strictEqual((await c.call('POST', `/rooms/${RID}/quizzes/${q2}/runs/${r2}/answer`, { idx: 0, answer: 1, reqId: 'rq-early1' }, st(3, S3))).body.error, 'closed');
    } finally { c.close(); }
});
