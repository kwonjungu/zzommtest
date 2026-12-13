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

// ---- T02 C-T02-5(D-T02-3): 종료된 수업의 판서로는 새 그림 사본을 못 낸다. 글 과제와 종료 전 사본은 그대로
test('수업이 끝난 뒤 그림 제출 거절: 3시간 자동 닫힘, 손으로 닫음, 다른 수업이 진행 중', async () => {
    const s = await setup();
    try {
        const tid = await s.mk({ title: '삼각형', kind: 'drawing' });
        const tidText = await s.mk({ title: '느낀 점', kind: 'text' });
        s.fb.docs.set(`class_lessons/${LID}/mine/${SID3}/strokes/k00000000000001`, pen(1, 0, 1));
        s.fb.docs.set(`class_lessons/${LID}/mine/${SID4}/strokes/k00000000000002`, pen(1, 0, 2));
        // 4번은 수업 중에 낸다(종료 전 사본)
        let r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st4, body: { drawing: { lid: LID, page: 1 } } });
        assert.strictEqual(r.status, 201);
        // 3시간 자동 닫힘: 문서는 아직 live 지만 closeAt 이 지남
        s.clock.add(3 * 3600000 + 1000);
        r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st3, body: { drawing: { lid: LID, page: 1 } } });
        assert.strictEqual(r.status, 409, `자동 닫힘 뒤 그림 제출은 거절(받은 ${r.status})`);
        assert.strictEqual(r.body.error, 'lesson_closed');
        assert.strictEqual(s.sub(tid, SID3), undefined, '제출 문서가 생기지 않음');
        // 손으로 닫음(status ended, 권한 문서 liveLid 비움)
        s.fb.docs.set(`class_lessons/${LID}`, { rid: RID, status: 'ended', page: 1, closeAt: s.clock.now() + 3600000 });
        const acc = s.fb.docs.get(`class_rooms/${RID}/access/now`);
        s.fb.docs.set(`class_rooms/${RID}/access/now`, { ...acc, liveLid: '' });
        r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st3, body: { drawing: { lid: LID, page: 1 } } });
        assert.strictEqual(r.status, 409); assert.strictEqual(r.body.error, 'lesson_closed');
        // 수업 문서는 live 로 남았는데 권한 문서는 다른 수업을 가리킴(새 수업이 열림)
        s.fb.docs.set(`class_lessons/${LID}`, { rid: RID, status: 'live', page: 1, closeAt: s.clock.now() + 3600000 });
        s.fb.docs.set(`class_rooms/${RID}/access/now`, { ...acc, liveLid: 'lnewnewnewnew' });
        r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st3, body: { drawing: { lid: LID, page: 1 } } });
        assert.strictEqual(r.status, 409, '진행 중 수업이 아닌 판서는 거절'); assert.strictEqual(r.body.error, 'lesson_closed');
        // 종료 전 사본은 그대로, 글 과제는 수업과 무관하게 낼 수 있다
        assert.strictEqual(s.sub(tid, SID4).drawing.strokes.length, 1, '종료 전 제출 사본 보존');
        r = await s.call('POST', `/rooms/${RID}/tasks/${tidText}/submit`, { student: s.st3, body: { text: '수업 끝나고 씀' } });
        assert.strictEqual(r.status, 201, '글 과제는 수업 종료와 무관');
    } finally { s.close(); }
});

test('사본을 읽는 사이 쪽을 지우면(세대 바뀜) 제출을 확정하지 않는다', async () => {
    const s = await setup();
    try {
        const tid = await s.mk({ title: '삼각형', kind: 'drawing' });
        const base = `class_lessons/${LID}/mine/${SID3}`;
        s.fb.docs.set(`${base}/strokes/k00000000000001`, pen(1, 0, 1));
        // 판서를 읽은 직후, 트랜잭션 전에 학생이 쪽을 지움
        const orig = s.fb.query.bind(s.fb);
        let bumped = false;
        s.fb.query = async (...a) => {
            const out = await orig(...a);
            if (!bumped && String(a[0]).endsWith('/strokes')) { bumped = true; s.fb.docs.set(`${base}/pages/p1`, { epoch: 1 }); }
            return out;
        };
        const r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st3, body: { drawing: { lid: LID, page: 1 } } });
        assert.strictEqual(r.status, 409, `지운 쪽의 옛 그림이 제출되면 안 됨(받은 ${r.status})`);
        assert.strictEqual(r.body.error, 'drawing_changed');
        assert.strictEqual(s.sub(tid, SID3), undefined);
    } finally { s.close(); }
});

// ---- T02 C-T02-5: 화면 모듈(public/tasks.js) — 제출 그림 미리보기와 학생 구독 범위
const { pathToFileURL } = require('url');
const path = require('path');
const loadUi = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'tasks.js')).href);
// 아주 작은 가짜 SVG 문서(속성만 기억)
const fakeDoc = () => ({ createElementNS: (ns, tag) => { const a = {}; return { tag, attrs: a, kids: [], setAttribute: (k, v) => { a[k] = String(v); }, getAttribute: k => a[k] ?? null, append(...c) { this.kids.push(...c); } }; } });

test('미리보기: 쪽 아래쪽 그림이 잘리지 않고, 삼각형과 정다각형은 판서와 같은 꼭짓점, 화살표는 머리까지', async () => {
    const { drawingSvg, PAGE_ASPECT } = await loadUi();
    global.document = fakeDoc();
    try {
        const pen = { tool: 'pen', color: '#1d1d1f', w: 0.004, pts: [0.5, 0.95, 0.5, 0.6, 0.9, 0.5] };   // 쪽 아래쪽(y 0.95)
        const tri = { tool: 'shape', kind: 'tri', x1: 0.5, y1: 0.5, x2: 0.5, y2: 0.3, color: '#2F6FEB', w: 0.004 };
        const poly = { tool: 'shape', kind: 'poly', n: 6, x1: 0.3, y1: 0.3, x2: 0.4, y2: 0.3, color: '#2F6FEB', w: 0.004 };
        const arrow = { tool: 'shape', kind: 'arrow', x1: 0.1, y1: 0.1, x2: 0.4, y2: 0.1, color: '#E5484D', w: 0.004 };
        const svg = drawingSvg({ strokes: [pen, tri, poly, arrow] }, 160);
        assert.strictEqual(svg.attrs.viewBox, `0 0 1 ${PAGE_ASPECT}`);
        const viewH = PAGE_ASPECT;
        const ys = s => s.split(' ').map(p => Number(p.split(',')[1]));
        const [penEl, triEl, polyEl, arrowBody, arrowHead] = svg.kids;
        assert.ok(ys(penEl.attrs.points).every(y => y <= viewH + 1e-9), `세로가 틀 안(높이 ${viewH})에 들어와야 함: ${penEl.attrs.points}`);
        assert.strictEqual(triEl.tag, 'polygon'); assert.strictEqual(triEl.attrs.points.split(' ').length, 3, '삼각형은 꼭짓점 셋');
        assert.strictEqual(polyEl.tag, 'polygon'); assert.strictEqual(polyEl.attrs.points.split(' ').length, 6, '정육각형은 꼭짓점 여섯');
        assert.ok(arrowBody && arrowHead && arrowHead.attrs.points.split(' ').length === 3, '화살표는 몸통과 머리');
    } finally { delete global.document; }
});

test('학생 구독 범위: 아직 낼 수 있는 과제만 실시간, 최대 10개', async () => {
    const { liveTaskIds } = await loadUi();
    const now = 1_000_000;
    const tasks = [];
    for (let i = 0; i < 30; i++) tasks.push({ id: 't' + String(i).padStart(14, '0'), status: i % 3 === 0 ? 'closed' : 'open', dueAt: i % 5 === 0 ? now - 1 : 0 });
    const ids = liveTaskIds(tasks, now);
    assert.ok(ids.length <= 10, `실시간 구독은 10개 이하(받은 ${ids.length})`);
    for (const id of ids) {
        const t = tasks.find(x => x.id === id);
        assert.notStrictEqual(t.status, 'closed', '닫힌 과제는 실시간으로 듣지 않음');
        assert.ok(!(t.dueAt && now > t.dueAt), '마감 지난 과제는 실시간으로 듣지 않음');
    }
});

// ===== 감사 AUD-b554cea8-r1 C4 =====
// Firestore 공식 크기 셈법: 문서 이름(경로 조각 바이트+1 합 + 16) + 필드(이름 바이트+1 + 값) + 32. 숫자 8, 글 바이트+1, 참거짓과 null 1
const fsValue = v => v === null || typeof v === 'boolean' ? 1 : typeof v === 'number' ? 8 : typeof v === 'string' ? Buffer.byteLength(v) + 1
    : Array.isArray(v) ? v.reduce((n, x) => n + fsValue(x), 0) : Object.entries(v).reduce((n, [k, x]) => n + Buffer.byteLength(k) + 1 + fsValue(x), 0);
const fsDoc = (p, d) => p.split('/').reduce((n, x) => n + Buffer.byteLength(x) + 1, 16) + fsValue(d) + 32;

test('C4: Firestore 문서 상한 1 MiB 를 넘을 그림은 저장 전에 413, 넘지 않으면 받는다', async () => {
    const s = await setup();
    try {
        const tid = await s.mk({ title: '색칠', kind: 'drawing' });
        const draw = (sid, strokes, points) => {
            const pts = Array.from({ length: points }, (_, i) => 0.1234 + (i % 7) / 10000).flatMap(x => [Number(x.toFixed(4)), 0.5678, 0.5]);
            for (let i = 0; i < strokes; i++) s.fb.docs.set(`class_lessons/${LID}/mine/${sid}/strokes/k${String(i).padStart(14, '0')}`, { ...pen(1, 0, i), pts });
        };
        draw(SID3, 100, 450);   // JSON 약 805KB, Firestore 약 1,084KB
        let r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st3, body: { drawing: { lid: LID, page: 1 } } });
        const big = s.sub(tid, SID3);
        assert.strictEqual(r.status, 413, big ? `저장될 크기 ${fsDoc(`class_rooms/${RID}/tasks/${tid}/subs/${SID3}`, big)}` : '');
        assert.strictEqual(r.body.error, 'drawing_too_big');
        draw(SID4, 100, 400);
        r = await s.call('POST', `/rooms/${RID}/tasks/${tid}/submit`, { student: s.st4, body: { drawing: { lid: LID, page: 1 } } });
        assert.strictEqual(r.status, 201);
        // 피드백을 가장 길게 달아도 상한 안
        await s.call('POST', `/rooms/${RID}/tasks/${tid}/subs/${SID4}/feedback`, { teacher: 'u1', body: { comment: '가'.repeat(300), stamp: 'great' } });
        assert.ok(fsDoc(`class_rooms/${RID}/tasks/${tid}/subs/${SID4}`, s.sub(tid, SID4)) < 1048576);
    } finally { s.close(); }
});
