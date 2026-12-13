'use strict';
// 작업 줄 I: 과제와 피드백(설계서 7-3). 다른 학생 제출 막힘, 판서 지운 뒤 사본 남음, 퇴장과 번호 넘기기 뒤 옛 제출 접근.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { createFakeFb } = require('./fakes/fake-fb');
const { createFakeRedis } = require('./fakes/fake-redis');
const { createFakeAuth } = require('./fakes/fake-auth');
const { createRouter, LIMIT } = require('../lib/tasks');

const RID = 'rabcdefghijk1', RID2 = 'rzzzzzzzzzzz2', LID = 'labcdefghijk1';
const SID3 = 'sabcdefghij03', SID4 = 'sabcdefghij04', SIDNEW = 'snewnewnewn03';

async function setup() {
    let t = Date.UTC(2026, 11, 14, 0, 0, 0);
    const clock = { now: () => t, add: ms => { t += ms; } };
    const fb = createFakeFb({ now: clock.now }), redis = createFakeRedis();
    const { CONSENT_VER } = require('../lib/rooms');
    fb.docs.set(`class_rooms/${RID}`, { name: '6-1', owner: 'u1', seats: 30 });
    fb.docs.set(`class_rooms/${RID}/access/now`, { liveLid: LID, seats: { 3: { ver: 1, sid: SID3 }, 4: { ver: 1, sid: SID4 } } });
    fb.docs.set(`class_rooms/${RID2}`, { name: '6-2', owner: 'u2', seats: 30 });
    fb.docs.set(`class_rooms/${RID2}/access/now`, { liveLid: '', seats: {} });
    fb.docs.set('class_teachers/u1', { name: '선생님', consentVer: CONSENT_VER });
    fb.docs.set('class_teachers/u2', { name: '옆반', consentVer: CONSENT_VER });
    fb.docs.set(`class_lessons/${LID}`, { rid: RID, status: 'live', page: 1, closeAt: t + 3 * 3600000 });
    const app = express();
    app.use('/api', createRouter({ fb, redis, auth: createFakeAuth({ fb }), now: clock.now }));
    const srv = app.listen(0);
    const base = `http://127.0.0.1:${srv.address().port}/api`;
    const call = async (method, path, { teacher, student, body } = {}) => {
        const h = { 'Content-Type': 'application/json' };
        if (teacher) h['X-Test-Teacher'] = teacher;
        if (student) h['X-Test-Student'] = student;
        const r = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
    };
    const st3 = `${RID}:3:${SID3}:1`, st4 = `${RID}:4:${SID4}:1`;
    const mk = async (body) => (await call('POST', `/rooms/${RID}/tasks`, { teacher: 'u1', body })).body.task.id;
    const sub = (tid, sid) => fb.docs.get(`class_rooms/${RID}/tasks/${tid}/subs/${sid}`);
    return { fb, redis, clock, call, st3, st4, mk, sub, close: () => srv.close() };
}
const pen = (page, epoch, at) => ({ page, epoch, tool: 'pen', color: '#1d1d1f', w: 0.004, pts: [0.1, 0.1, 0.5, 0.2, 0.2, 0.5], by: 3, at });

test('교사 과제 만들기: 동의, 주인 확인, 형식 검사', async () => {
    const s = await setup();
    try {
        let r = await s.call('POST', `/rooms/${RID}/tasks`, { teacher: 'u1', body: { title: '삼각형 그리기', kind: 'drawing', dueAt: 0 } });
        assert.strictEqual(r.status, 201);
        assert.match(r.body.task.id, /^t[a-z0-9]{14}$/);
        assert.strictEqual(r.body.task.status, 'open');
        r = await s.call('POST', `/rooms/${RID}/tasks`, { teacher: 'u2', body: { title: '남의 반' } });
        assert.strictEqual(r.status, 403, '다른 교사는 못 만든다');
        r = await s.call('POST', `/rooms/${RID}/tasks`, { teacher: 'u1', body: { title: '', kind: 'text' } });
        assert.strictEqual(r.body.error, 'bad_title');
        r = await s.call('POST', `/rooms/${RID}/tasks`, { teacher: 'u1', body: { title: '사진', kind: 'photo' } });
        assert.strictEqual(r.body.error, 'bad_kind', '사진 제출은 보류');
        s.fb.docs.set('class_teachers/u1', { name: '선생님', consentVer: 0 });
        r = await s.call('POST', `/rooms/${RID}/tasks`, { teacher: 'u1', body: { title: '동의 전' } });
        assert.strictEqual(r.status, 403); assert.strictEqual(r.body.error, 'consent_required');
    } finally { s.close(); }
});

test('글 제출: 한 번만, 다시 내기는 교사가 허용할 때만', async () => {
    const s = await setup();
    try {
        const tid = await s.mk({ title: '느낀 점', kind: 'text' });
        let r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st3, body: { text: '재미있었다' } });
        assert.strictEqual(r.status, 201); assert.strictEqual(r.body.submission.count, 1);
        assert.strictEqual(s.sub(tid, SID3).text, '재미있었다');
        r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st3, body: { text: '고침' } });
        assert.strictEqual(r.body.error, 'already_submitted');
        // 교사가 이 학생만 다시 내기 허용 → 한 번 고칠 수 있고 다시 닫힌다
        r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/subs/${SID3}/redo`, { teacher: 'u1', body: { allow: true } });
        assert.strictEqual(r.status, 200);
        r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st3, body: { text: '고침' } });
        assert.strictEqual(r.status, 201); assert.strictEqual(r.body.submission.count, 2);
        assert.strictEqual(s.sub(tid, SID3).redo, false);
        r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st3, body: { text: '또' } });
        assert.strictEqual(r.body.error, 'already_submitted');
        // 과제 전체 다시 내기 허용
        await s.call('PATCH', `/rooms/${RID}/tasks/${tid}`, { teacher: 'u1', body: { allowResubmit: true } });
        r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st3, body: { text: '또' } });
        assert.strictEqual(r.status, 201);
    } finally { s.close(); }
});

test('마감과 닫기 뒤 제출 거절, 제출 형식은 못 바꿈', async () => {
    const s = await setup();
    try {
        const tid = await s.mk({ title: '마감', kind: 'text', dueAt: Date.UTC(2026, 11, 14, 1, 0, 0) });
        s.clock.add(2 * 3600000);
        let r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st3, body: { text: '늦음' } });
        assert.strictEqual(r.body.error, 'task_due');
        const tid2 = await s.mk({ title: '닫기', kind: 'text' });
        await s.call('PATCH', `/rooms/${RID}/tasks/${tid2}`, { teacher: 'u1', body: { status: 'closed' } });
        r = await s.call('POST', `/rooms/${RID}/tasks/${tid2}/submit`, { student: s.st3, body: { text: '닫힘' } });
        assert.strictEqual(r.body.error, 'task_closed');
        r = await s.call('PATCH', `/rooms/${RID}/tasks/${tid2}`, { teacher: 'u1', body: { kind: 'drawing' } });
        assert.strictEqual(r.body.error, 'kind_fixed');
    } finally { s.close(); }
});

test('다른 학생 제출 접근 막힘: 경로가 sid 별이고, 다른 반 학생은 제출 못 함, 남의 제출에 피드백은 교사만', async () => {
    const s = await setup();
    try {
        const tid = await s.mk({ title: '글', kind: 'text' });
        await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st3, body: { text: '3번 글' } });
        await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st4, body: { text: '4번 글' } });
        assert.strictEqual(s.sub(tid, SID3).text, '3번 글', '4번 제출이 3번 문서를 덮지 않음');
        assert.strictEqual(s.sub(tid, SID4).text, '4번 글');
        // 다른 반 학생 출입증으로 이 반 과제 제출
        let r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: `${RID2}:3:${SID3}:1`, body: { text: '침입' } });
        assert.strictEqual(r.status, 403); assert.strictEqual(r.body.error, 'other_room');
        // 학생은 피드백 경로를 못 씀(교사 머리 없음)
        r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/subs/${SID4}/feedback`, { student: s.st3, body: { comment: '장난' } });
        assert.strictEqual(r.status, 401);
        r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/subs/${SID4}/feedback`, { teacher: 'u2', body: { comment: '옆반' } });
        assert.strictEqual(r.status, 403, '다른 반 교사도 못 씀');
        r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/subs/${SID4}/feedback`, { teacher: 'u1', body: { comment: '잘 썼어요', stamp: 'great' } });
        assert.strictEqual(r.status, 200);
        assert.deepStrictEqual(s.sub(tid, SID4).feedback.stamp, 'great');
        assert.strictEqual(s.sub(tid, SID3).feedback, null, '3번 제출에는 피드백이 없음');
        r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/subs/${SID4}/feedback`, { teacher: 'u1', body: { stamp: 'gold' } });
        assert.strictEqual(r.body.error, 'bad_stamp');
    } finally { s.close(); }
});

test('그림 제출: 지금 세대 각자 판서만 사본으로, 수업 판서를 지워도 제출 사본이 남음', async () => {
    const s = await setup();
    try {
        const tid = await s.mk({ title: '삼각형', kind: 'drawing' });
        const base = `class_lessons/${LID}/mine/${SID3}`;
        s.fb.docs.set(`${base}/strokes/k00000000000001`, pen(2, 0, 1));      // 옛 세대(지운 쪽)
        s.fb.docs.set(`${base}/pages/p2`, { epoch: 1 });
        s.fb.docs.set(`${base}/strokes/k00000000000002`, pen(2, 1, 3));
        s.fb.docs.set(`${base}/strokes/k00000000000003`, { ...pen(2, 1, 2), tool: 'shape', pts: undefined, kind: 'tri', x1: 0.5, y1: 0.5, x2: 0.6, y2: 0.4 });
        s.fb.docs.set(`${base}/strokes/k00000000000004`, pen(3, 0, 4));      // 다른 쪽
        s.fb.docs.set(`class_lessons/${LID}/mine/${SID4}/strokes/k00000000000005`, pen(2, 1, 5));   // 다른 학생
        let r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st3, body: { drawing: { lid: LID, page: 2 } } });
        assert.strictEqual(r.status, 201);
        const d = s.sub(tid, SID3).drawing;
        assert.strictEqual(d.strokes.length, 2, '지금 세대, 그 쪽, 자기 것만');
        assert.deepStrictEqual(d.strokes.map(x => x.tool), ['shape', 'pen'], '그린 순서(at)대로');
        assert.ok(d.strokes.every(x => x.by === undefined && x.at === undefined), '누가와 언제는 사본에 넣지 않음');
        // 수업 판서를 정리 작업처럼 모두 지운다
        for (const k of [...s.fb.docs.keys()]) if (k.startsWith(`class_lessons/${LID}`)) s.fb.docs.delete(k);
        assert.strictEqual(s.sub(tid, SID3).drawing.strokes.length, 2, '제출 사본은 그대로');
        // 빈 쪽, 다른 반 수업
        r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st4, body: { drawing: { lid: LID, page: 2 } } });
        assert.strictEqual(r.status, 404, '수업이 지워졌으면 없음');
        s.fb.docs.set('class_lessons/lzzzzzzzzzzz2', { rid: RID2, status: 'live' });
        r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st4, body: { drawing: { lid: 'lzzzzzzzzzzz2', page: 1 } } });
        assert.strictEqual(r.status, 404, '다른 반 수업의 판서는 못 냄');
    } finally { s.close(); }
});

test('그림이 상한을 넘으면 413', async () => {
    const s = await setup();
    try {
        const tid = await s.mk({ title: '많이', kind: 'drawing' });
        for (let i = 0; i <= LIMIT.drawingStrokes; i++) s.fb.docs.set(`class_lessons/${LID}/mine/${SID3}/strokes/k${String(i).padStart(14, '0')}`, pen(1, 0, i));
        const r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st3, body: { drawing: { lid: LID, page: 1 } } });
        assert.strictEqual(r.status, 413); assert.strictEqual(r.body.error, 'drawing_too_big');
    } finally { s.close(); }
});

test('퇴장(ver 올림) 뒤 옛 출입증으로 제출 거절, 번호 넘기기 뒤 새 학생은 앞 학생 제출을 못 덮음', async () => {
    const s = await setup();
    try {
        const tid = await s.mk({ title: '글', kind: 'text', allowResubmit: true });
        await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st3, body: { text: '앞 학생 글' } });
        // 퇴장: ver 2 로
        const acc = s.fb.docs.get(`class_rooms/${RID}/access/now`);
        s.fb.docs.set(`class_rooms/${RID}/access/now`, { ...acc, seats: { ...acc.seats, 3: { ver: 2, sid: SID3 } } });
        let r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st3, body: { text: '퇴장 뒤' } });
        assert.strictEqual(r.status, 401); assert.strictEqual(r.body.error, 'pass_revoked');
        assert.strictEqual(s.sub(tid, SID3).text, '앞 학생 글');
        // 번호 넘기기: ver 3, sid 새로
        s.fb.docs.set(`class_rooms/${RID}/access/now`, { ...acc, seats: { ...acc.seats, 3: { ver: 3, sid: SIDNEW } } });
        r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: `${RID}:3:${SID3}:3`, body: { text: '옛 sid 로 위장' } });
        assert.strictEqual(r.body.error, 'pass_revoked', '옛 sid 는 ver 가 맞아도 거절');
        r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: `${RID}:3:${SIDNEW}:3`, body: { text: '새 학생 글' } });
        assert.strictEqual(r.status, 201); assert.strictEqual(r.body.submission.count, 1, '새 학생은 처음 제출');
        assert.strictEqual(s.sub(tid, SID3).text, '앞 학생 글', '앞 학생 제출은 그대로(교사만 봄)');
        assert.strictEqual(s.sub(tid, SIDNEW).text, '새 학생 글');
    } finally { s.close(); }
});

test('제출 횟수 제한(분당 10)', async () => {
    const s = await setup();
    try {
        const tid = await s.mk({ title: '글', kind: 'text', allowResubmit: true });
        let last;
        for (let i = 0; i < 11; i++) last = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st3, body: { text: 'x' + i } });
        assert.strictEqual(last.status, 429);
    } finally { s.close(); }
});
