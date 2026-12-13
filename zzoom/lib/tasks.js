'use strict';
// 과제와 피드백(설계서 7-3, 6장). Codle 처럼 반 안에 과제 목록을 둔다.
//   class_rooms/{rid}/tasks/{tid}        과제(교사만 씀, 반 학생이 읽음)
//   class_rooms/{rid}/tasks/{tid}/subs/{sid}  학생 제출과 교사 피드백(교사, 그 sid 학생만 읽음)
// 제출은 번호가 아니라 기록 주인(sid)으로 둔다(D-02-4). 번호를 넘겨받은 새 학생은 sid 가 달라 앞 학생 제출을 보거나 덮어쓰지 못한다.
// 그림 과제는 제출 순간 그 쪽의 지금 세대 판서를 제출 문서 안에 사본으로 넣는다. 수업 판서가 30일 뒤 지워져도 제출은 학년도 끝까지 남는다.
// 사진 제출은 보류(D-01-5). 모든 쓰기는 서버가 검사한 뒤 한다.
const express = require('express');
const U = require('./shared/util');
const { K, incrEx } = require('./shared/redis');

const KINDS = ['text', 'drawing'];
const STAMPS = ['great', 'good', 'try'];   // 칭찬 도장: 참 잘했어요, 잘했어요, 다시 해 봐요
const LIMIT = {
    title: 60, body: 1000, text: 2000, comment: 300,
    tasksPerRoom: 200,           // 반 하나의 과제 수(학년도 동안)
    drawingStrokes: 300,         // 각자 쪽 상한(lib/strokes.js LIMIT.minePage)과 같음
    drawingBytes: 1000000,       // Firestore 셈법으로 잰 그림 크기. 문서 상한 1 MiB(1,048,576)에서 이름, 피드백 몫을 남김
    scan: 4000                   // 쪽 하나를 읽을 때 상한(옛 세대가 남아 있어도 넉넉히)
};
const RATE = { submitPerMin: 10, teacherPerMin: 60 };

const roomPath = rid => `class_rooms/${rid}`;
const taskPath = (rid, tid) => `class_rooms/${rid}/tasks/${tid}`;
const subPath = (rid, tid, sid) => `class_rooms/${rid}/tasks/${tid}/subs/${sid}`;
const accessPath = rid => `class_rooms/${rid}/access/now`;
const TID_RE = /^t[a-z0-9]{14}$/;

function cleanTask(b, partial) {
    const o = {};
    if (!partial || b.title !== undefined) { o.title = U.str(b.title, LIMIT.title); U.check(o.title, 400, 'bad_title', '과제 제목을 적어 주세요.'); }
    if (!partial || b.body !== undefined) o.body = U.str(b.body, LIMIT.body);
    if (!partial) { o.kind = b.kind === undefined ? 'text' : b.kind; U.check(KINDS.includes(o.kind), 400, 'bad_kind', '제출 형식은 글 또는 그림입니다.'); }
    if (!partial || b.dueAt !== undefined) {
        o.dueAt = b.dueAt === null || b.dueAt === undefined || b.dueAt === 0 ? 0 : Number(b.dueAt);
        U.check(o.dueAt === 0 || U.isNum(o.dueAt), 400, 'bad_due', '마감 시각이 올바르지 않습니다.');
    }
    if (!partial || b.allowResubmit !== undefined) o.allowResubmit = b.allowResubmit === true;
    if (partial && b.status !== undefined) { U.check(['open', 'closed'].includes(b.status), 400, 'bad_status', '과제 상태는 open 또는 closed 입니다.'); o.status = b.status; }
    return o;
}

// 제출 문서에 넣을 판서 사본: 필요한 그림 값만 남긴다(누가, 언제 같은 값은 빼서 크기를 줄임)
const DRAW_KEYS = ['tool', 'color', 'w', 'pts', 'kind', 'x1', 'y1', 'x2', 'y2', 'n', 'rot', 'fill', 'group'];
const slim = s => Object.fromEntries(DRAW_KEYS.filter(k => s[k] !== undefined).map(k => [k, s[k]]));
// Firestore 가 세는 값 크기: 숫자 8, 글 바이트+1, 참거짓과 null 1, 배열은 합, 맵은 이름(바이트+1)과 값의 합.
// JSON 글자 수로 재면 "0.5," 가 4바이트라 실제(8바이트)보다 작게 나와, 통과한 그림이 저장에서 거절된다
function storedBytes(v) {
    if (typeof v === 'number') return 8;
    if (typeof v === 'string') return Buffer.byteLength(v) + 1;
    if (Array.isArray(v)) return v.reduce((n, x) => n + storedBytes(x), 0);
    if (v && typeof v === 'object') return Object.entries(v).reduce((n, [k, x]) => n + Buffer.byteLength(k) + 1 + storedBytes(x), 0);
    return 1;
}
// 진행 중인 수업인가: 끝남 표시가 없고 3시간 자동 닫기 시각 전(정리 작업에 닫기를 맡기지 않는다, 설계서 5-3)
const lessonOpen = (l, t) => !!l && l.status === 'live' && !(Number(l.closeAt) > 0 && t >= Number(l.closeAt));

function createRouter({ fb, redis, auth, now = Date.now }) {
    const router = express.Router();
    router.use(express.json({ limit: '256kb' }));
    const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
    const { assertConsent } = require('./lessons');

    async function rate(id, bucket, max) {
        const w = Math.floor(now() / 60000);
        let n;
        try { n = await incrEx(redis, K.rl(id, bucket, w), 61); }
        catch { U.fail(503, 'redis_down', '잠시 뒤에 다시 하세요.'); }
        U.check(n <= max, 429, 'rate_limited', '요청이 너무 잦습니다. 잠시 뒤에 다시 하세요.', { retryAfter: 60 - Math.floor((now() % 60000) / 1000) });
    }
    const ridOk = (req, res, next) => U.RID_RE.test(req.params.rid) ? next() : res.status(404).json({ error: 'not_found', message: '반이 없습니다.' });
    const tidOk = (req, res, next) => TID_RE.test(req.params.tid) ? next() : res.status(404).json({ error: 'not_found', message: '과제가 없습니다.' });
    const teacherGate = [ridOk, auth.teacher(), auth.ownRoom(), wrap(async (req, res, next) => {
        await assertConsent(fb, req.teacher.uid);
        await rate(req.teacher.uid, 'task_t', RATE.teacherPerMin);
        next();
    })];

    // ---- 교사: 과제 만들기
    router.post('/rooms/:rid/tasks', ...teacherGate, wrap(async (req, res) => {
        const rid = req.params.rid, t = now();
        const o = cleanTask(req.body || {}, false);
        const tid = U.newId('t');
        await fb.runTransaction(async tx => {
            const room = await tx.get(roomPath(rid));
            U.check(room && room.status !== 'deleting', 404, 'not_found', '반이 없습니다.');
            const n = Number(room.taskCount) || 0;
            U.check(n < LIMIT.tasksPerRoom, 409, 'task_limit', `과제는 반마다 ${LIMIT.tasksPerRoom}개까지 만들 수 있습니다.`);
            tx.update(roomPath(rid), { taskCount: n + 1 });
            tx.set(taskPath(rid, tid), { ...o, status: 'open', createdAt: t, updatedAt: t });
        });
        res.status(201).json({ task: { id: tid, ...o, status: 'open', createdAt: t } });
    }));

    // ---- 교사: 과제 고치기(제목, 설명, 마감, 다시 내기 허용, 닫기). 제출 형식은 바꾸지 않는다(이미 낸 제출과 어긋나지 않게)
    router.patch('/rooms/:rid/tasks/:tid', tidOk, ...teacherGate, wrap(async (req, res) => {
        const { rid, tid } = req.params;
        const b = req.body || {};
        U.check(b.kind === undefined, 400, 'kind_fixed', '제출 형식은 바꿀 수 없습니다. 새 과제를 만들어 주세요.');
        const o = cleanTask(b, true);
        U.check(Object.keys(o).length, 400, 'nothing', '바꿀 것이 없습니다.');
        const cur = await fb.get(taskPath(rid, tid));
        U.check(cur, 404, 'not_found', '과제가 없습니다.');
        await fb.update(taskPath(rid, tid), { ...o, updatedAt: now() });
        res.json({ task: { id: tid, ...cur, ...o } });
    }));

    // ---- 교사: 피드백(댓글과 칭찬 도장). 제출이 있어야 한다
    router.post('/rooms/:rid/tasks/:tid/subs/:sid/feedback', tidOk, ...teacherGate, wrap(async (req, res) => {
        const { rid, tid, sid } = req.params;
        U.check(U.SID_RE.test(sid), 404, 'not_found', '제출이 없습니다.');
        const b = req.body || {};
        const comment = U.str(b.comment, LIMIT.comment);
        const stamp = b.stamp === undefined || b.stamp === null || b.stamp === '' ? '' : b.stamp;
        U.check(!stamp || STAMPS.includes(stamp), 400, 'bad_stamp', '칭찬 도장이 올바르지 않습니다.');
        U.check(comment || stamp, 400, 'nothing', '댓글이나 칭찬 도장을 골라 주세요.');
        const t = now();
        const fbk = { comment, stamp, at: t };
        await fb.runTransaction(async tx => {
            const sub = await tx.get(subPath(rid, tid, sid));
            U.check(sub && sub.submittedAt, 404, 'not_found', '제출이 없습니다.');
            tx.update(subPath(rid, tid, sid), { feedback: fbk });
        });
        res.json({ feedback: fbk });
    }));

    // ---- 교사: 이 학생에게 다시 내기 허용 또는 막기(과제 전체 허용과 따로)
    router.post('/rooms/:rid/tasks/:tid/subs/:sid/redo', tidOk, ...teacherGate, wrap(async (req, res) => {
        const { rid, tid, sid } = req.params;
        U.check(U.SID_RE.test(sid), 404, 'not_found', '제출이 없습니다.');
        const allow = (req.body || {}).allow === true;
        await fb.runTransaction(async tx => {
            const sub = await tx.get(subPath(rid, tid, sid));
            U.check(sub && sub.submittedAt, 404, 'not_found', '제출이 없습니다.');
            tx.update(subPath(rid, tid, sid), { redo: allow });
        });
        res.json({ redo: allow });
    }));

    // ---- 학생: 제출. 글은 body.text, 그림은 body.drawing = { lid, page }(그 쪽 지금 세대 각자 판서를 사본으로)
    router.post('/rooms/:rid/tasks/:tid/submit', ridOk, tidOk, auth.student(), wrap(async (req, res) => {
        const { rid, tid } = req.params;
        const s = req.student;
        U.check(s.rid === rid, 403, 'other_room', '다른 반의 과제입니다.');
        await rate(s.sid, 'task_s', RATE.submitPerMin);
        const b = req.body || {};
        const t = now();

        // 그림 사본은 트랜잭션 밖에서 미리 읽는다(판서는 수백 개라 트랜잭션 읽기 상한과 시간을 아낌). 주인과 세대는 아래서 다시 확인
        let drawing = null, text = '';
        const task0 = await fb.get(taskPath(rid, tid));
        U.check(task0, 404, 'not_found', '과제가 없습니다.');
        if (task0.kind === 'drawing') {
            const d = b.drawing || {};
            U.check(U.LID_RE.test(String(d.lid)), 400, 'bad_drawing', '그림을 그린 수업을 골라 주세요.');
            const page = Number(d.page);
            U.check(Number.isInteger(page) && page >= 1 && page <= 200, 400, 'bad_drawing', '그림을 그린 쪽을 골라 주세요.');
            const lesson = await fb.get(`class_lessons/${d.lid}`);
            U.check(lesson && lesson.rid === rid, 404, 'not_found', '그 수업을 찾을 수 없습니다.');
            // 끝난 수업(손으로 닫음, 3시간 자동 닫힘)의 판서로는 새 사본을 만들지 않는다(T02 D-T02-3). 트랜잭션 안에서 한 번 더 본다
            U.check(lessonOpen(lesson, t), 409, 'lesson_closed', '수업이 끝나서 그 판서로는 낼 수 없어요. 선생님께 말씀드려요.');
            const base = `class_lessons/${d.lid}/mine/${s.sid}`;
            const epoch = Number((await fb.get(`${base}/pages/p${page}`))?.epoch) || 0;
            // 색인 없이: 같음 조건 하나(page)만 묻고 세대 거르기와 시각 정렬은 코드에서(tests/indexes.test.js)
            const rows = await fb.query(`${base}/strokes`, { where: [['page', '==', page]], limit: LIMIT.scan });
            const cur = rows.map(r => r.data).filter(x => (Number(x.epoch) || 0) === epoch).sort((a, c) => (a.at || 0) - (c.at || 0));
            U.check(cur.length > 0, 400, 'empty_drawing', '그 쪽에 그린 그림이 없습니다.');
            U.check(cur.length <= LIMIT.drawingStrokes, 413, 'drawing_too_big', '그림이 너무 많아 낼 수 없습니다.');
            drawing = { lid: d.lid, page, epoch, strokes: cur.map(slim) };
            U.check(storedBytes(drawing) <= LIMIT.drawingBytes, 413, 'drawing_too_big', '그림이 너무 커서 낼 수 없습니다.');
        } else {
            text = U.str(b.text, LIMIT.text);
            U.check(text, 400, 'empty_text', '낼 글을 적어 주세요.');
        }

        const out = await fb.runTransaction(async tx => {
            // 읽기를 모두 먼저(Firestore 트랜잭션 규칙)
            const access = await tx.get(accessPath(rid));
            const task = await tx.get(taskPath(rid, tid));
            const sub = await tx.get(subPath(rid, tid, s.sid));
            const lessonNow = drawing ? await tx.get(`class_lessons/${drawing.lid}`) : null;
            const pageNow = drawing ? await tx.get(`class_lessons/${drawing.lid}/mine/${s.sid}/pages/p${drawing.page}`) : null;
            const seat = access?.seats?.[String(s.no)];
            // 권한 문서와 다시 비교한다: 퇴장, 코드 새로 뽑기(ver), 번호 넘기기(sid)가 그 순간 제출을 막는다
            U.check(seat && Number(seat.ver) === Number(s.ver) && seat.sid === s.sid, 401, 'pass_revoked', '출입증이 바뀌었습니다. 코드를 다시 넣어 주세요.');
            U.check(task, 404, 'not_found', '과제가 없습니다.');
            U.check(task.kind === task0.kind, 409, 'task_changed', '과제가 바뀌었습니다. 다시 열어 주세요.');
            U.check(task.status === 'open', 409, 'task_closed', '선생님이 과제를 닫았습니다.');
            if (drawing) {
                // 사본을 읽은 뒤 수업이 끝났거나 다른 수업이 열렸으면 확정하지 않는다
                U.check(lessonOpen(lessonNow, t) && lessonNow.rid === rid && access?.liveLid === drawing.lid, 409, 'lesson_closed', '수업이 끝나서 그 판서로는 낼 수 없어요. 선생님께 말씀드려요.');
                // 사본을 읽는 사이 쪽을 지웠으면(세대 바뀜) 옛 그림이 들어가지 않게
                U.check((Number(pageNow?.epoch) || 0) === drawing.epoch, 409, 'drawing_changed', '그 쪽 그림이 바뀌었어요. 다시 내 주세요.');
            }
            U.check(!(Number(task.dueAt) > 0 && t > Number(task.dueAt)), 409, 'task_due', '마감이 지났습니다.');
            const already = !!(sub && sub.submittedAt);
            U.check(!already || task.allowResubmit === true || sub.redo === true, 409, 'already_submitted', '이미 냈습니다. 선생님이 다시 내기를 허용하면 고칠 수 있어요.');
            const doc = {
                sid: s.sid, no: s.no, ver: s.ver, kind: task.kind,
                text: task.kind === 'text' ? text : '', drawing: task.kind === 'drawing' ? drawing : null,
                submittedAt: t, firstAt: already ? (sub.firstAt || sub.submittedAt) : t,
                count: (already ? Number(sub.count) || 1 : 0) + 1,
                redo: false,   // 다시 내기 허용은 한 번 쓰면 닫힌다
                feedback: already ? (sub.feedback || null) : null
            };
            tx.set(subPath(rid, tid, s.sid), doc);
            return doc;
        });
        res.status(201).json({ submission: { kind: out.kind, submittedAt: out.submittedAt, count: out.count } });
    }));

    router.use((err, req, res, next) => {
        if (err instanceof U.ClassError) {
            if (err.status === 429 && err.extra?.retryAfter) res.set('Retry-After', String(err.extra.retryAfter));
            return res.status(err.status).json({ error: err.code, message: err.message, ...(err.extra && err.status !== 429 ? err.extra : {}) });
        }
        if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'bad_json', message: '요청 형식이 올바르지 않습니다.' });
        next(err);
    });
    return router;
}

module.exports = { createRouter, LIMIT, STAMPS, KINDS, TID_RE };
