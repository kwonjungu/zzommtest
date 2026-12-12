'use strict';
// 퀴즈팀 줄 Q2: 원본, 배포 회차 고정, 각자 풀기, 실시간, 재전송, 퇴장과 닫힌 수업(시험표 Q01-laneD, Q02-laneB)
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { createFakeFb } = require('./fakes/fake-fb');
const { createFakeRedis } = require('./fakes/fake-redis');
const { createFakeAuth } = require('./fakes/fake-auth');
const { createRouter, keyKey, ballotKey } = require('../lib/quiz');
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
    app.use((err, req, res, next) => res.status(500).json({ error: 'internal' }));   // 운영 server.js 공통 처리기 흉내
    const srv = app.listen(0);
    const base = `http://127.0.0.1:${srv.address().port}/api`;
    const call = async (method, path, body, who) => {
        const h = { 'Content-Type': 'application/json' };
        if (who && who.t) h['X-Test-Teacher'] = who.t;
        if (who && who.s) h['X-Test-Student'] = who.s;
        const r = await fetch(base + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
        const text = await r.text();
        return { status: r.status, body: text ? JSON.parse(text) : null, raw: text };
    };
    return { fb, redis, clock, call, close: () => srv.close() };
}
const T1 = { t: 'u1' }, T2 = { t: 'u2' };
const st = (no, sid, rid = RID, ver = 1) => ({ s: `${rid}:${no}:${sid}:${ver}` });
const quizP = (qid) => `class_rooms/${RID}/quizzes/${qid}`;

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
        assert.ok(c.redis.keysLike(/./).every(k => k.startsWith('class:')));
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
        const mine = c.fb.docs.get(`${quizP(qid)}/runs/${runId}/students/${S3}`);   // T02: 정답은 자기 결과 문서에만
        assert.strictEqual(mine.reveal[0].answer, 1);
        assert.strictEqual(mine.reveal[0].explain, '꼭짓점은 3개');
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

// ===== T02 결함 재현(D-T02-4, D-T02-5) =====
const runP = (qid, runId) => `${quizP(qid)}/runs/${runId}`;
const ans = (qid, runId) => `/rooms/${RID}/quizzes/${qid}/runs/${runId}/answer`;

test('T02: 실시간 회차 문서(학생이 읽음)에 시작 전부터 전체 문항이 들어가면 안 된다', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await liveRun(c, qid, 30);
        const run = c.fb.docs.get(runP(qid, runId));
        assert.ok(!('items' in run), '실시간 회차 문서에 items 가 있음');
        for (const it of ITEMS) assert.ok(!JSON.stringify(run).includes(it.q), '문항이 회차 문서에 노출: ' + it.q);
        await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/next`, {}, T1);
        const live = c.fb.docs.get(`class_lessons/${LID}/quiz/live`);
        assert.strictEqual(live.item.q, ITEMS[0].q);   // 지금 문항은 실시간 문서로만
        assert.ok(!JSON.stringify(c.fb.docs.get(runP(qid, runId))).includes(ITEMS[1].q));
    } finally { c.close(); }
});

test('T02: 각자 풀기 정답은 반 공통 회차 문서에 두지 않고 마감 뒤 students/{sid} 에만(답 안 낸 학생 포함)', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await selfRun(c, qid, 60000);
        await c.call('POST', ans(qid, runId), { idx: 0, answer: 1, reqId: 'rv-s3-001' }, st(3, S3));
        c.clock.add(60001);
        assert.strictEqual((await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/sync`, {}, st(4, S4))).status, 200);
        const run = c.fb.docs.get(runP(qid, runId));
        assert.strictEqual(run.status, 'closed');
        assert.ok(!('reveal' in run) && !JSON.stringify(run).includes('꼭짓점은 3개'), '정답이 공통 문서에 있음');
        const r3 = c.fb.docs.get(`${runP(qid, runId)}/students/${S3}`), r4 = c.fb.docs.get(`${runP(qid, runId)}/students/${S4}`);
        assert.strictEqual(r3.reveal[0].answer, 1); assert.strictEqual(r3.reveal[0].explain, '꼭짓점은 3개');
        assert.ok(r4 && r4.reveal && r4.reveal.length === 3, '답 안 낸 학생도 자기 문서로 정답을 봄');
    } finally { c.close(); }
});

test('T02: 일찍 마감 중 Redis 오류면 정답을 공개하지 않고, 그 뒤 새 답도 받지 않는다', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await selfRun(c, qid);
        const realEval = c.redis.eval.bind(c.redis);
        let failed = false;
        c.redis.eval = async (script, keys, args) => {   // 원표 마감 당기기(cq:close_now)만 한 번 실패
            if (!failed && /^-- cq:close_now/.test(script)) { failed = true; throw new Error('redis 오류 흉내'); }
            return realEval(script, keys, args);
        };
        const rv = await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/reveal`, {}, T1);
        const run = c.fb.docs.get(runP(qid, runId));
        const revealed = !!(run.reveal || (c.fb.docs.get(`${runP(qid, runId)}/students/${S3}`) || {}).reveal);
        const late = await c.call('POST', ans(qid, runId), { idx: 0, answer: 1, reqId: 'rv-late-01' }, st(3, S3));
        assert.ok(!(revealed && late.status === 200), `정답 공개(${rv.status}) 뒤 새 답 ${late.status} 접수`);
        assert.notStrictEqual(rv.status, 200, '마감 실패를 무시하고 성공으로 응답');
        assert.ok(!revealed, '마감이 실패했는데 정답 공개');
    } finally { c.close(); }
});

test('T02: Redis 접수 뒤 결과 저장이 실패해도 같은 요청 재전송으로 결과 문서가 복구된다', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await selfRun(c, qid);
        const rp = `${runP(qid, runId)}/students/${S3}`;
        let fail = true;
        c.fb.hooks.beforeOp = async (op, p) => { if (fail && p === rp) { fail = false; throw new Error('저장 실패 흉내'); } };
        c.fb.hooks.beforeWrite = async (op, paths) => { if (fail && paths.includes(rp)) { fail = false; throw new Error('저장 실패 흉내'); } };
        const first = await c.call('POST', ans(qid, runId), { idx: 0, answer: 1, reqId: 'rc-s3-001' }, st(3, S3));
        assert.notStrictEqual(first.status, 200);
        const again = await c.call('POST', ans(qid, runId), { idx: 0, answer: 1, reqId: 'rc-s3-001' }, st(3, S3));
        assert.strictEqual(again.status, 200, again.raw);
        assert.strictEqual(c.fb.docs.get(rp)?.answers?.[0]?.ok, true, '재전송 뒤에도 결과 문서가 없음');
    } finally { c.close(); }
});

test('T02: 같은 학생이 다른 문항을 동시에 내도 결과가 서로 덮이지 않는다', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await selfRun(c, qid);
        await Promise.all([
            c.call('POST', ans(qid, runId), { idx: 0, answer: 1, reqId: 'cc-s3-000' }, st(3, S3)),
            c.call('POST', ans(qid, runId), { idx: 1, answer: 'O', reqId: 'cc-s3-001' }, st(3, S3)),
            c.call('POST', ans(qid, runId), { idx: 2, answer: '오각형', reqId: 'cc-s3-002' }, st(3, S3))
        ]);
        const r = c.fb.docs.get(`${runP(qid, runId)}/students/${S3}`);
        assert.deepStrictEqual(Object.keys(r.answers).sort(), ['0', '1', '2']);
        assert.strictEqual(r.score, 3);
    } finally { c.close(); }
});

test('T02: 다음 문항을 동시에 두 번 눌러도 한 번만 넘어간다', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await liveRun(c, qid, 30);
        const p = `/rooms/${RID}/quizzes/${qid}/runs/${runId}/next`;
        const [a, b] = await Promise.all([c.call('POST', p, { from: -1 }, T1), c.call('POST', p, { from: -1 }, T1)]);
        const ok = [a, b].filter(r => r.status === 200);
        assert.strictEqual(ok.length, 1, `${a.status} ${b.status}`);
        assert.strictEqual(c.fb.docs.get(runP(qid, runId)).idx, 0);
    } finally { c.close(); }
});

test('T02: 앞 문항 공개 요청이 이미 넘어간 지금 문항의 실시간 문서를 덮지 않는다', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await liveRun(c, qid, 30);
        await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/next`, {}, T1);
        // 공개 요청이 run(idx 0)을 읽은 사이 실시간 문서는 이미 다음 문항으로 바뀐 상황
        const lp = `class_lessons/${LID}/quiz/live`;
        c.fb.docs.set(lp, { ...c.fb.docs.get(lp), idx: 1, item: { type: 'ox', q: ITEMS[1].q }, done: false });
        await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/reveal`, {}, T1);
        const live = c.fb.docs.get(lp);
        assert.strictEqual(live.idx, 1);
        assert.strictEqual(live.done, false, '옛 문항 공개가 지금 문항을 덮음');
        assert.ok(!('answer' in live) || live.answer === undefined);
    } finally { c.close(); }
});

test('T02: 번호를 넘긴 뒤 순위에 옛 학생 점수를 새 학생 별명으로 발표하지 않는다', async () => {
    const c = await setup();
    try {
        const qid = await makeQuiz(c), runId = await liveRun(c, qid, 30);
        await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/next`, {}, T1);
        await c.call('POST', ans(qid, runId), { idx: 0, answer: 1, reqId: 'rk-s3-001' }, st(3, S3));
        // 3번을 다른 학생에게 넘김: sid 바뀌고 좌석 별명도 새 학생 것
        const ap = `class_rooms/${RID}/access/now`, acc = c.fb.docs.get(ap);
        c.fb.docs.set(ap, { ...acc, seats: { ...acc.seats, 3: { ver: 2, sid: S5 } } });
        c.fb.docs.set(`class_rooms/${RID}/seats/3`, { nick: '새친구' });
        await c.call('POST', `/rooms/${RID}/quizzes/${qid}/runs/${runId}/reveal`, {}, T1);
        const names = c.fb.docs.get(`class_lessons/${LID}/quiz/live`).ranking.map(r => r.nick);
        assert.ok(!names.includes('새친구'), '옛 점수에 새 별명: ' + names.join(','));
    } finally { c.close(); }
});

test('T02: 문항 만들기(quiz-gen) 형식(mc4, question, 정답 글, 낱말 짝 묶음)을 그대로 받는다', async () => {
    const c = await setup();
    try {
        const gen = [
            { kind: 'mc4', question: '꼭짓점 수는?', choices: ['1', '2', '3', '4'], answer: '3', explain: '', evidence: '삼각형은 꼭짓점이 3개', needsReview: true, checked: true },
            { kind: 'ox', question: '원은 꼭짓점이 없다', choices: null, answer: 'O', pairs: null, explain: '', evidence: '원은 꼭짓점이 없다', checked: true },
            { kind: 'pair', question: '낱말과 뜻', choices: null, answer: null, pairs: [{ term: '변', meaning: '도형의 선' }, { term: '꼭짓점', meaning: '선이 만나는 점' }, { term: '각', meaning: '두 변이 벌어진 정도' }], explain: '', evidence: '변은 도형의 선', checked: true }
        ];
        const r = await c.call('POST', `/rooms/${RID}/quizzes`, { title: '생성', items: gen }, T1);
        assert.strictEqual(r.status, 201, r.raw);
        const items = c.fb.docs.get(quizP(r.body.qid)).items;
        assert.strictEqual(items[0].type, 'mc'); assert.strictEqual(items[0].answer, 2); assert.strictEqual(items[0].q, '꼭짓점 수는?');
        assert.strictEqual(items[1].type, 'ox');
        assert.strictEqual(items[2].type, 'pair'); assert.strictEqual(items[2].pairs.length, 3);
    } finally { c.close(); }
});
