'use strict';
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { createFakeFb } = require('./fakes/fake-fb');
const { createFakeRedis } = require('./fakes/fake-redis');
const { createFakeAuth } = require('./fakes/fake-auth');
const { createRouter, voteKey, publishDraft, closePoll, draftPath, unval, tally, LUA_OPEN, LUA_CLOSE } = require('../lib/polls');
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

test('W02: 잘 모르겠어요는 낸 답으로 세고, 교사 활동표에서만 보이며 공개 결과에는 나오지 않음', async () => {
    const t = await setup();
    try {
        await t.fb.set(`class_rooms/${RID}/access/now`, { liveLid: LID, seats: { 3: { ver: 1, sid: 's000000000003' }, 4: { ver: 1, sid: 's000000000004' } } });
        const pid = await mk(t, { kind: 'choice', question: '어느 것이 더 클까요?', options: ['1/2', '1/3'] });
        const sent = await t.student(`/lessons/${LID}/polls/${pid}/answer`, { unsure: true }, 3);
        assert.strictEqual(sent.status, 200);
        assert.deepStrictEqual(await sent.json(), { ok: true, accepted: true });
        assert.strictEqual(await t.redis.hget(voteKey(LID, pid), 'v:s000000000003'), 'a:__zzoom_unsure__not_a_student_answer__');
        const mine = await (await t.student(`/lessons/${LID}/polls/${pid}/mine`, null, 3, 'GET')).json();
        assert.deepStrictEqual(mine, { answered: true, unsure: true });
        const tally = await (await t.teacher(`/lessons/${LID}/polls/${pid}/tally`, null, 'GET')).json();
        assert.strictEqual(tally.total, 1); assert.strictEqual(tally.unsure, 1); assert.deepStrictEqual(tally.nos, [3]);
        const activity = await (await t.teacher(`/lessons/${LID}/activity`, null, 'GET')).json();
        assert.deepStrictEqual(activity.polls[0].answers[3], { unsure: true });
        assert.strictEqual((await t.student(`/lessons/${LID}/activity`, null, 3, 'GET')).status, 401);
        await t.teacher(`/lessons/${LID}/polls/${pid}/reveal`, {});
        const publicPoll = await t.fb.get(`class_lessons/${LID}/polls/${pid}`);
        assert.deepStrictEqual(publicPoll.result, { total: 0, counts: [0, 0] });
        assert.ok(!JSON.stringify(publicPoll).includes('잘 모르겠어요'));

        const shortPid = await mk(t, { kind: 'short', question: '한 줄로 적어요.' });
        assert.strictEqual((await t.student(`/lessons/${LID}/polls/${shortPid}/answer`, { unsure: true }, 4)).status, 200);
        const shortTally = await (await t.teacher(`/lessons/${LID}/polls/${shortPid}/tally`, null, 'GET')).json();
        assert.strictEqual(shortTally.unsure, 1); assert.deepStrictEqual(shortTally.answers, []);
        await t.teacher(`/lessons/${LID}/polls/${shortPid}/reveal`, {});
        const shortPublic = await t.fb.get(`class_lessons/${LID}/polls/${shortPid}`);
        assert.deepStrictEqual(shortPublic.result, { total: 0, counts: [], answers: [] });
        const all = await (await t.teacher(`/lessons/${LID}/activity`, null, 'GET')).json();
        assert.deepStrictEqual(all.polls.find(p => p.question === '한 줄로 적어요.').answers[4], { unsure: true });

        const textPid = await mk(t, { kind: 'short', question: '그대로 답해요.' });
        assert.strictEqual((await t.student(`/lessons/${LID}/polls/${textPid}/answer`, { text: '__unsure__' }, 5)).status, 200);
        const textTally = await (await t.teacher(`/lessons/${LID}/polls/${textPid}/tally`, null, 'GET')).json();
        assert.strictEqual(textTally.unsure, undefined);
        assert.deepStrictEqual(textTally.answers, [{ text: '__unsure__', count: 1 }]);

        const labelPid = await mk(t, { kind: 'short', question: '문장으로 답해요.' });
        assert.strictEqual((await t.student(`/lessons/${LID}/polls/${labelPid}/answer`, { text: '잘 모르겠어요' }, 6)).status, 200);
        await t.teacher(`/lessons/${LID}/polls/${labelPid}/reveal`, { picks: ['잘 모르겠어요'] });
        const labelPublic = await t.fb.get(`class_lessons/${LID}/polls/${labelPid}`);
        assert.deepStrictEqual(labelPublic.result.answers, [{ text: '잘 모르겠어요', count: 1 }]);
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
        // 교사는 공개 전에 원문을 본다
        const tl = await (await t.teacher(`/lessons/${LID}/polls/${pid}/tally`, null, 'GET')).json();
        assert.deepStrictEqual(tl.answers[0], { text: '3개', count: 2 });
        // 학생 전체에는 교사가 고른 답만(D-T03-5)
        await t.teacher(`/lessons/${LID}/polls/${pid}/reveal`, { picks: ['3개'] });
        const doc = await t.fb.get(`class_lessons/${LID}/polls/${pid}`);
        assert.strictEqual(doc.result.total, 3);
        assert.deepStrictEqual(doc.result.answers, [{ text: '3개', count: 2 }]);
        assert.ok(!JSON.stringify(doc).includes('ㄱㄱㄱ'));   // 고르지 않은 답은 공개 문서에 없음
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

// ===== T02 C-T02-6: 닫힌 수업의 내 답 조회, 번호 양도, 마감과 공개 경합, 화면 재진입 =====

test('닫힌 수업(3시간 자동 닫기, 손으로 닫기)에서는 내 답 조회도 거절', async () => {
    const t = await setup();
    try {
        const pid = await mk(t, { kind: 'ox', question: 'q' });
        await t.student(`/lessons/${LID}/polls/${pid}/answer`, { choice: 0 });
        let r = await t.student(`/lessons/${LID}/polls/${pid}/mine`, null, 3, 'GET');
        assert.strictEqual(r.status, 200);
        t.clock.t += 3 * 3600000;   // 자동 닫기 시각
        r = await t.student(`/lessons/${LID}/polls/${pid}/mine`, null, 3, 'GET');
        assert.strictEqual(r.status, 409); assert.strictEqual((await r.json()).error, 'lesson_closed');
    } finally { t.srv.close(); }
    const t2 = await setup();
    try {
        const pid = await mk(t2, { kind: 'ox', question: 'q' });
        await t2.fb.update(`class_rooms/${RID}/access/now`, { liveLid: '' });   // 손으로 닫기와 같은 권한 문서 상태
        const r = await t2.student(`/lessons/${LID}/polls/${pid}/mine`, null, 3, 'GET');
        assert.strictEqual(r.status, 409);
    } finally { t2.srv.close(); }
});

test('다른 반 학생은 이 수업의 내 답을 조회할 수 없음', async () => {
    const t = await setup();
    try {
        const pid = await mk(t, { kind: 'ox', question: 'q' });
        const r = await t.student(`/lessons/${LID}/polls/${pid}/mine`, null, 3, 'GET', OTHER_RID);
        assert.strictEqual(r.status, 403); assert.strictEqual((await r.json()).error, 'other_room');
    } finally { t.srv.close(); }
});

test('번호 양도 뒤 새 학생(새 sid)은 앞 학생의 답을 보지 못하고 자기 첫 답을 낼 수 있다', async () => {
    const t = await setup();
    try {
        const pid = await mk(t, { kind: 'choice', question: 'q', options: ['가', '나'] });
        const call = (sid, path, body, method = 'POST') => fetch(path, {
            method, headers: { 'Content-Type': 'application/json', 'X-Test-Student': `${RID}:3:${sid}:2` }, body: method === 'GET' ? undefined : JSON.stringify(body || {})
        });
        const base = `http://127.0.0.1:${t.srv.address().port}/api/lessons/${LID}/polls/${pid}`;
        let r = await call('soldoldoldold', `${base}/answer`, { choice: 0 });
        assert.strictEqual(r.status, 200);
        r = await call('snewnewnewnew', `${base}/mine`, null, 'GET');
        assert.deepStrictEqual(await r.json(), { answered: false });   // 앞 학생 답이 새지 않음
        r = await call('snewnewnewnew', `${base}/answer`, { choice: 1 });
        assert.strictEqual(r.status, 200);
        const h = await t.redis.hgetall(voteKey(LID, pid));
        assert.strictEqual(h['v:soldoldoldold'], 'a:0'); assert.strictEqual(h['v:snewnewnewnew'], 'a:1');   // 'a:' 접두(AUD-C L4)
        assert.strictEqual(h['c:0'], '1'); assert.strictEqual(h['c:1'], '1');
    } finally { t.srv.close(); }
});

test('공개 뒤 늦게 도착한 답은 Lua 에서 거절되고 공개 집계는 바뀌지 않는다(마감과 공개 경합)', async () => {
    const t = await setup();
    try {
        const pid = await mk(t, { kind: 'ox', question: 'q' });
        await t.student(`/lessons/${LID}/polls/${pid}/answer`, { choice: 0 }, 3);
        // 늦은 답이 문서 검사(open)를 지난 뒤 공개가 끼어든 상황: 문서는 아직 open 으로 두고 원표만 닫힌 상태를 만든다
        let r = await t.teacher(`/lessons/${LID}/polls/${pid}/reveal`, {});
        assert.strictEqual(r.status, 200);
        const shown = (await t.fb.get(`class_lessons/${LID}/polls/${pid}`)).result;
        await t.fb.update(`class_lessons/${LID}/polls/${pid}`, { status: 'open' });
        r = await t.student(`/lessons/${LID}/polls/${pid}/answer`, { choice: 1 }, 4);
        assert.strictEqual(r.status, 409); assert.strictEqual((await r.json()).error, 'poll_closed');
        const h = await t.redis.hgetall(voteKey(LID, pid));
        assert.strictEqual(h['v:s000000000004'], undefined);
        assert.deepStrictEqual(shown, { total: 1, counts: [1, 0] });
    } finally { t.srv.close(); }
});

test('원표가 만료된 뒤 마감이나 공개를 해도 수명 없는 Redis 키가 남지 않는다', async () => {
    const t = await setup();
    try {
        const pid = await mk(t, { kind: 'ox', question: 'q' });
        await t.redis.del(voteKey(LID, pid));   // 31일 수명이 다 된 상황
        let r = await t.teacher(`/lessons/${LID}/polls/${pid}/close`, {});
        assert.strictEqual(r.status, 200);
        r = await t.teacher(`/lessons/${LID}/polls/${pid}/reveal`, {});
        assert.strictEqual(r.status, 200);
        const e = t.redis.data.get(voteKey(LID, pid));   // 가짜 Redis 내부: {v, exp}
        assert.ok(e && e.exp > 0, '원표 키에 수명이 없음');
    } finally { t.srv.close(); }
});

// 화면 모듈: DOM 없이 최소 가짜 요소로 시험
function fakeEl() {
    const ls = [];
    return {
        innerHTML: '', ls,
        addEventListener(type, fn, opt) { const sig = opt && opt.signal; if (sig?.aborted) return; const rec = { type, fn }; ls.push(rec); sig?.addEventListener?.('abort', () => { const i = ls.indexOf(rec); if (i >= 0) ls.splice(i, 1); }); },
        removeEventListener(type, fn) { const i = ls.findIndex(l => l.type === type && l.fn === fn); if (i >= 0) ls.splice(i, 1); },
        querySelector() { return null; },
        fire(type, target) { for (const l of [...ls]) if (l.type === type) l.fn({ target, preventDefault() {} }); }
    };
}
const choiceTarget = i => ({ closest: sel => sel === '.poll-choice' ? { dataset: { i: String(i) } } : null });
const unsureTarget = { closest: sel => sel === '.poll-unsure' ? { disabled: false } : null };
// U-D3-1: 보기를 고른 뒤 '이 답으로 내기'(.poll-submit)를 눌러야 낸다
const submitTarget = { closest: sel => sel === '.poll-submit' ? {} : null };

test('화면 재진입: 같은 요소에 다시 붙여도 한 번 누르면 답 요청은 한 번, 보내는 중 두 번 눌러도 한 번', async () => {
    const { mountStudentPoll } = await import('../public/polls.js');
    const el = fakeEl();
    let posts = 0, release;
    const ctx = { lid: LID, call: (m, path) => { if (m === 'GET') return Promise.resolve({ answered: false }); posts++; return new Promise(r => { release = r; }); } };
    const poll = { kind: 'ox', question: 'q', status: 'open', shown: false, options: ['O', 'X'] };
    const a = mountStudentPoll(el, ctx, 'pabcdefghijklmn', poll);
    a.destroy?.();
    mountStudentPoll(el, ctx, 'pabcdefghijklmn', poll);   // 화면 재진입
    await new Promise(r => setImmediate(r));
    el.fire('click', choiceTarget(0));
    assert.strictEqual(posts, 0, '보기만 누르면 아직 내지 않는다');
    el.fire('click', choiceTarget(1));   // 다른 보기로 바꿔 고름
    el.fire('click', submitTarget);
    el.fire('click', submitTarget);   // 보내는 중 또 누름
    assert.strictEqual(posts, 1, `답 요청 ${posts}번`);
    release({ ok: true, accepted: true });
});

test('화면 재진입: destroy 없이 다시 붙여도 앞 붙임의 클릭 처리기가 남지 않는다', async () => {
    const { mountStudentPoll } = await import('../public/polls.js');
    const el = fakeEl();
    let posts = 0;
    const ctx = { lid: LID, call: m => m === 'GET' ? Promise.resolve({ answered: false }) : (posts++, Promise.resolve({ ok: true })) };
    const poll = { kind: 'ox', question: 'q', status: 'open', shown: false, options: ['O', 'X'] };
    mountStudentPoll(el, ctx, 'pabcdefghijklmn', poll);
    mountStudentPoll(el, ctx, 'pabcdefghijklmn', poll);
    await new Promise(r => setImmediate(r));
    el.fire('click', choiceTarget(0));
    el.fire('click', submitTarget);
    assert.strictEqual(posts, 1, `답 요청 ${posts}번`);
});


test('학생 화면: 공개 전에는 집계가 없고, 낸 답이 보이며, 공개 뒤 막대에 내 답 표시', async () => {
    const { mountStudentPoll } = await import('../public/polls.js');
    const el = fakeEl();
    const ctx = { lid: LID, call: m => Promise.resolve(m === 'GET' ? { answered: false } : { ok: true, accepted: true }) };
    const poll = { kind: 'choice', question: '과일은?', status: 'open', shown: false, options: ['사과', '<배>'] };
    const p = mountStudentPoll(el, ctx, 'pabcdefghijklmn', poll);
    assert.ok(!el.innerHTML.includes('선택형'));
    el.fire('click', choiceTarget(1));
    assert.ok(el.innerHTML.includes('aria-pressed="true"') && el.innerHTML.includes('이 답으로 내기'), '고른 보기 표시와 내기 단추');
    assert.ok(!el.innerHTML.includes('답을 냈어요'));
    el.fire('click', submitTarget);
    await new Promise(r => setImmediate(r));
    assert.ok(el.innerHTML.includes('답을 냈어요')); assert.ok(el.innerHTML.includes('&lt;배&gt;')); assert.ok(!el.innerHTML.includes('사과'));
    assert.ok(!el.innerHTML.includes('명'));
    p.update({ ...poll, status: 'closed', shown: true, result: { total: 2, counts: [1, 1] } });
    assert.ok(el.innerHTML.includes('2명 답함')); assert.strictEqual(el.innerHTML.split('내 답').length - 1, 1);
});

test('W02 화면: 잘 모르겠어요를 고르고 내면 낸 표시가 나오며 새로 고침 뒤 복원', async () => {
    const { mountStudentPoll } = await import('../public/polls.js');
    const el = fakeEl(), sent = [];
    const p = mountStudentPoll(el, { lid: LID, call: (m, path, body) => {
        if (m === 'GET') return Promise.resolve({ answered: false });
        sent.push(body); return Promise.resolve({ ok: true, accepted: true });
    } }, 'pabcdefghijklmn', { kind: 'choice', question: '고르세요', status: 'open', shown: false, options: ['가', '나'] });
    el.fire('click', unsureTarget);
    assert.ok(el.innerHTML.includes('aria-pressed="true"') && el.innerHTML.includes('잘 모르겠어요로 내기'));
    el.fire('click', submitTarget);
    await new Promise(r => setImmediate(r));
    assert.deepStrictEqual(sent, [{ unsure: true }]);
    assert.ok(el.innerHTML.includes('잘 모르겠어요로 냈어요.'));
    p.destroy();

    const restored = fakeEl();
    mountStudentPoll(restored, { lid: LID, call: () => Promise.resolve({ answered: true, unsure: true }) }, 'pabcdefghijklmn', { kind: 'choice', question: '고르세요', status: 'open', shown: false, options: ['가', '나'] });
    await new Promise(r => setImmediate(r));
    assert.ok(restored.innerHTML.includes('잘 모르겠어요로 냈어요.'));
});

test('W02 짧은 글: 답 칸을 비워도 잘 모르겠어요로 제출할 수 있다', async () => {
    const { mountStudentPoll } = await import('../public/polls.js');
    const el = fakeEl(), sent = [];
    el.querySelector = selector => selector === '.poll-input' ? { value: '', focus() {} } : null;
    mountStudentPoll(el, { lid: LID, call: (m, path, body) => {
        if (m === 'GET') return Promise.resolve({ answered: false });
        sent.push(body); return Promise.resolve({ ok: true, accepted: true });
    } }, 'pabcdefghijklmn', { kind: 'short', question: '한 줄로 적어요.', status: 'open', shown: false });
    el.fire('click', unsureTarget);
    el.fire('submit', {});
    await new Promise(r => setImmediate(r));
    assert.deepStrictEqual(sent, [{ unsure: true }]);
    assert.ok(el.innerHTML.includes('잘 모르겠어요로 냈어요.'));
});

test('W14 최근 질문 다시 쓰기: 출제한 질문만 최신 3개, 답과 pid 없이 새 초안 재료로 돌린다', async () => {
    const { recentQuestionDrafts } = await import('../public/teacher-question.js');
    const out = recentQuestionDrafts([
        { qid: 'qold', kind: 'ox', question: '오래된 질문', pid: 'pold', publishedAt: 1, answers: { 3: 0 } },
        { qid: 'qnew', kind: 'short', question: '최근 질문', pid: 'pnew', publishedAt: 9, answers: { 4: '답' } },
        { qid: 'qdraft', kind: 'choice', question: '아직 안 낸 질문', updatedAt: 10, options: ['가', '나'] },
        ...Array.from({ length: 4 }, (_, i) => ({ qid: `q${i}`, kind: 'ox', question: `질문 ${i}`, pid: `p${i}`, publishedAt: 5 + i }))
    ]);
    assert.deepStrictEqual(out.map(x => x.question), ['최근 질문', '질문 3', '질문 2']);
    assert.ok(out.every(x => !('pid' in x) && !('answers' in x)));
    const draft = (qid, kind, question, at, options) => ({ qid, kind, question, pid: 'p' + qid, publishedAt: at, options });
    const uniq = recentQuestionDrafts([draft('a', 'ox', '이해했나요?', 9), draft('b', 'choice', '과일은?', 8, ['배', '귤']), draft('c', 'choice', '과일은?', 7, ['배', '귤']), draft('d', 'choice', '과일은?', 6, ['감', '귤'])]);
    assert.deepStrictEqual(uniq.map(x => x.qid), ['b', 'd'], '빠른 질문에 있는 것과 똑같은 질문은 되풀이하지 않는다');
});

test('U-D3-1: 끊겨서 못 낸 답은 연결이 돌아오면 같은 답을 한 번 다시 보내고, already_answered 는 낸 것으로 본다', async () => {
    const { mountStudentPoll } = await import('../public/polls.js');
    const handlers = {};
    const had = globalThis.window;
    globalThis.window = { addEventListener: (t, fn) => { handlers[t] = fn; }, removeEventListener: t => { delete handlers[t]; } };
    try {
        const el = fakeEl();
        const sent = [];
        let answeredOnServer = false;
        const ctx = { lid: LID, call: (m, path, body) => {
            if (m === 'GET') return Promise.resolve(answeredOnServer ? { answered: true, choice: 1 } : { answered: false });
            sent.push(body);
            // 첫 번째: 서버는 받았지만 응답이 끊김. 두 번째(다시 보냄): 이미 접수됨
            if (sent.length === 1) { answeredOnServer = true; return Promise.reject(Object.assign(new Error('인터넷 연결을 확인해 주세요.'), { status: 0, code: 'network' })); }
            return Promise.reject(Object.assign(new Error('이미 답했어요.'), { status: 409, code: 'already_answered' }));
        } };
        const poll = { kind: 'ox', question: 'q', status: 'open', shown: false, options: ['O', 'X'] };
        const p = mountStudentPoll(el, ctx, 'pabcdefghijklmn', poll);
        await new Promise(r => setImmediate(r));
        el.fire('click', choiceTarget(1)); el.fire('click', submitTarget);
        await new Promise(r => setImmediate(r));
        assert.ok(el.innerHTML.includes('연결되면 같은 답을 다시 보낼게요'), '기다림 안내');
        el.fire('click', submitTarget);   // 기다리는 동안 눌러도 보내지 않는다
        assert.strictEqual(sent.length, 1);
        assert.strictEqual(typeof handlers.online, 'function');
        handlers.online();
        for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r));
        assert.deepStrictEqual(sent, [{ choice: 1 }, { choice: 1 }], '같은 답을 한 번만 다시');
        assert.ok(el.innerHTML.includes('답을 냈어요'), el.innerHTML);
        assert.ok(el.innerHTML.includes('<b>X</b>'), '서버의 내 답');
        p.destroy();
    } finally { if (had === undefined) delete globalThis.window; else globalThis.window = had; }
});

test('U-D3-1: 다시 보내도 끊기면 오류 안내를 보이고 다시 누를 수 있다. 짧은 글은 내기 한 번으로 낸다', async () => {
    const { mountStudentPoll } = await import('../public/polls.js');
    const handlers = {};
    const had = globalThis.window;
    globalThis.window = { addEventListener: (t, fn) => { handlers[t] = fn; }, removeEventListener: t => { delete handlers[t]; } };
    try {
        const el = fakeEl();
        let posts = 0;
        const ctx = { lid: LID, call: m => m === 'GET' ? Promise.resolve({ answered: false }) : (posts++, Promise.reject(Object.assign(new Error('인터넷 연결을 확인해 주세요.'), { status: 0, code: 'network' }))) };
        const p = mountStudentPoll(el, ctx, 'pabcdefghijklmn', { kind: 'ox', question: 'q', status: 'open', shown: false, options: ['O', 'X'] });
        el.fire('click', choiceTarget(0)); el.fire('click', submitTarget);
        await new Promise(r => setImmediate(r));
        handlers.online();
        for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r));
        assert.strictEqual(posts, 2, '처음 한 번과 다시 한 번');
        assert.ok(el.innerHTML.includes('poll-err'), '오류 안내');
        assert.ok(!el.innerHTML.includes('disabled'), '다시 누를 수 있음');
        p.destroy();
        // 짧은 글: 내기
        const el2 = fakeEl();
        const got = [];
        el2.querySelector = () => ({ value: ' 분수 ', focus() {} });
        mountStudentPoll(el2, { lid: LID, call: (m, path, body) => m === 'GET' ? Promise.resolve({ answered: false }) : (got.push(body), Promise.resolve({ ok: true })) }, 'pabcdefghijklmn', { kind: 'short', question: 'q', status: 'open', shown: false });
        assert.ok(el2.innerHTML.includes('>내기<'));
        el2.fire('submit', {});
        await new Promise(r => setImmediate(r));
        assert.deepStrictEqual(got, [{ text: '분수' }]);
    } finally { if (had === undefined) delete globalThis.window; else globalThis.window = had; }
});

// ===== 초기 앱 E 줄: 준비와 출제 분리(아스트라 T03 D-T03-5), 감사 AUD-C L4, L5 =====
const draft = async (t, body) => { const r = await t.teacher(`/lessons/${LID}/drafts`, { op: 'create', ...body }); assert.strictEqual(r.status, 201); return (await r.json()).qid; };

test('준비한 질문은 학생이 읽을 수 있는 곳에 없다(미래 질문 노출 0)', async () => {
    const t = await setup();
    try {
        const q1 = await draft(t, { kind: 'choice', question: '다음 쪽 질문', options: ['가', '나'] });
        const q2 = await draft(t, { kind: 'short', question: '나중 질문' });
        // polls 모음(학생이 읽는 곳)은 비어 있고, 준비한 질문은 drafts(교사만)에만
        const polls = await t.fb.list(`class_lessons/${LID}/polls`, {});
        assert.strictEqual((polls.docs || []).length, 0);
        assert.ok(await t.fb.get(draftPath(LID, q1))); assert.ok(await t.fb.get(draftPath(LID, q2)));
        // 학생 경로로는 준비한 질문에 닿을 길이 없다: 목록과 내기는 교사 전용
        let r = await t.student(`/lessons/${LID}/drafts`, null, 3, 'GET');
        assert.strictEqual(r.status, 401);
        r = await t.student(`/lessons/${LID}/drafts/${q1}/publish`, {});
        assert.strictEqual(r.status, 401);
        // 준비 id 를 문항 id 자리에 넣어도 답할 수 없다
        r = await t.student(`/lessons/${LID}/polls/${q1}/answer`, { choice: 0 });
        assert.strictEqual(r.status, 404);
        // 내면 그때 처음 polls 에 하나 생기고, 나머지 준비 질문은 여전히 없다
        const out = await publishDraft(t.fb, t.redis, LID, q1, () => t.clock.t);
        const after = await t.fb.list(`class_lessons/${LID}/polls`, {});
        assert.strictEqual(after.docs.length, 1);
        assert.strictEqual(after.docs[0].id, out.pid);
        assert.ok(!JSON.stringify(after.docs).includes('나중 질문'));
    } finally { t.srv.close(); }
});

test('publishDraft 는 멱등이다: 다시 불러도 다시 열지 않고 같은 pid(뒤로 가도 자동 재출제 없음)', async () => {
    const t = await setup();
    try {
        const qid = await draft(t, { kind: 'ox', question: '삼각형의 변은 셋?' });
        const a = await publishDraft(t.fb, t.redis, LID, qid, () => t.clock.t);
        assert.strictEqual(a.existing, false); assert.strictEqual(a.poll.qid, qid);
        await closePoll(t.fb, t.redis, LID, a.pid, () => t.clock.t);
        const b = await publishDraft(t.fb, t.redis, LID, qid, () => t.clock.t);
        assert.strictEqual(b.existing, true); assert.strictEqual(b.pid, a.pid);
        assert.strictEqual(b.poll.status, 'closed');   // 닫힌 문항을 다시 열지 않음
        const all = await t.fb.list(`class_lessons/${LID}/polls`, {});
        assert.strictEqual(all.docs.length, 1);
        // 낸 뒤에는 고치거나 지울 수 없음
        let r = await t.teacher(`/lessons/${LID}/drafts`, { op: 'update', qid, question: '바꿈' });
        assert.strictEqual(r.status, 409);
        r = await t.teacher(`/lessons/${LID}/drafts`, { op: 'delete', qid });
        assert.strictEqual(r.status, 409);
    } finally { t.srv.close(); }
});

test('publishDraft 동시 두 번: 문항은 하나만 생긴다', async () => {
    const t = await setup();
    try {
        const qid = await draft(t, { kind: 'ox', question: 'q' });
        const rs = await Promise.allSettled([publishDraft(t.fb, t.redis, LID, qid, () => t.clock.t), publishDraft(t.fb, t.redis, LID, qid, () => t.clock.t)]);
        const ok = rs.filter(x => x.status === 'fulfilled').map(x => x.value);
        const pids = new Set(ok.map(x => x.pid));
        assert.ok(pids.size <= 1);
        const all = await t.fb.list(`class_lessons/${LID}/polls`, {});
        assert.strictEqual(all.docs.length, 1);
    } finally { t.srv.close(); }
});

test('R3-4: 트랜잭션이 충돌로 다시 돌아 다른 요청이 먼저 잡은 것을 보면, 문항을 또 만들지 않는다', async () => {
    const t = await setup();
    try {
        const qid = await draft(t, { kind: 'ox', question: 'q' });
        // 실제 Firestore 처럼: 첫 시도는 쓰지 못하고 버려지고, 그사이 다른 요청이 잡은 뒤 다시 돈다
        const fb = { ...t.fb, runTransaction: async fn => {
            await fn({ get: p => t.fb.get(p), set() {}, update() {}, delete() {} });
            await t.fb.update(draftPath(LID, qid), { publishing: t.clock.t });
            return t.fb.runTransaction(fn);
        } };
        await assert.rejects(publishDraft(fb, t.redis, LID, qid, () => t.clock.t), e => e.code === 'publishing');
        assert.strictEqual((await t.fb.list(`class_lessons/${LID}/polls`, {})).docs.length, 0);
    } finally { t.srv.close(); }
});

test('준비한 질문 만들기, 고치기, 지우기와 남의 반 교사 거절, 학생 답은 낸 뒤에만', async () => {
    const t = await setup();
    try {
        const qid = await draft(t, { kind: 'choice', question: '처음', options: ['가', '나'] });
        let r = await t.teacher(`/lessons/${LID}/drafts`, { op: 'update', qid, question: '고침' });
        assert.strictEqual(r.status, 200); assert.strictEqual((await t.fb.get(draftPath(LID, qid))).question, '고침');
        r = await t.teacher(`/lessons/${LID}/drafts`, null, 'GET');
        assert.strictEqual((await r.json()).drafts.length, 1);
        r = await t.teacher(`/lessons/${LID}/drafts`, { op: 'create', kind: 'ox', question: 'x' }, 'POST', 't2');
        assert.strictEqual(r.status, 403);
        r = await t.teacher(`/lessons/${LID}/drafts`, { op: 'create', kind: 'bad', question: 'x' });
        assert.strictEqual(r.status, 400);
        r = await t.teacher(`/lessons/${LID}/drafts/${qid}/publish`, {});
        assert.strictEqual(r.status, 201);
        const { pid } = await r.json();
        r = await t.student(`/lessons/${LID}/polls/${pid}/answer`, { choice: 1 });
        assert.strictEqual(r.status, 200);
        const q2 = await draft(t, { kind: 'ox', question: '지울 것' });
        r = await t.teacher(`/lessons/${LID}/drafts`, { op: 'delete', qid: q2 });
        assert.strictEqual(r.status, 200); assert.strictEqual(await t.fb.get(draftPath(LID, q2)), null);
    } finally { t.srv.close(); }
});

test('closePoll: 닫힌 뒤 답 거절, 멱등, 수명 있는 원표', async () => {
    const t = await setup();
    try {
        const pid = await mk(t, { kind: 'ox', question: 'q' });
        const a = await closePoll(t.fb, t.redis, LID, pid, () => t.clock.t);
        assert.strictEqual(a.changed, true);
        const b = await closePoll(t.fb, t.redis, LID, pid, () => t.clock.t);
        assert.strictEqual(b.changed, false);
        const r = await t.student(`/lessons/${LID}/polls/${pid}/answer`, { choice: 0 });
        assert.strictEqual(r.status, 409);
        const e = t.redis.data.get(voteKey(LID, pid));
        assert.ok(e && e.exp > 0);
    } finally { t.srv.close(); }
});

test('AUD-C L4: JSON 처럼 보이는 짧은 답("null", "[1,2]")도 그대로 돌아온다', async () => {
    const t = await setup();
    try {
        const pid = await mk(t, { kind: 'short', question: 'q' });
        await t.student(`/lessons/${LID}/polls/${pid}/answer`, { text: 'null' }, 1);
        await t.student(`/lessons/${LID}/polls/${pid}/answer`, { text: '[1,2]' }, 2);
        const m1 = await (await t.student(`/lessons/${LID}/polls/${pid}/mine`, null, 1, 'GET')).json();
        assert.deepStrictEqual(m1, { answered: true, text: 'null' });
        const tl = await (await t.teacher(`/lessons/${LID}/polls/${pid}/tally`, null, 'GET')).json();
        assert.deepStrictEqual(tl.answers.map(a => a.text).sort(), ['[1,2]', 'null']);
        // Upstash 가 접두 없는 옛 값을 풀어서 돌려줘도 견딘다
        assert.strictEqual(unval(null), null); assert.strictEqual(unval([1, 2]), '[1,2]'); assert.strictEqual(unval('a:null'), 'null');
        assert.deepStrictEqual(tally({ 'v:x': 'a:[1,2]', 'v:y': [1, 2] }, { kind: 'short' }).answers, [{ text: '[1,2]', count: 2 }]);
    } finally { t.srv.close(); }
});

test('AUD-C L5: 원표 열기와 닫기는 HSET 과 EXPIRE 를 Lua 하나로(따로 부르지 않음)', async () => {
    const t = await setup();
    try {
        const before = { hset: t.redis.calls.hset || 0, expire: t.redis.calls.expire || 0 };
        const counts = {};
        const origH = t.redis.hset, origE = t.redis.expire;
        t.redis.hset = async (...a) => { counts.hset = (counts.hset || 0) + 1; return origH(...a); };
        t.redis.expire = async (...a) => { counts.expire = (counts.expire || 0) + 1; return origE(...a); };
        const pid = await mk(t, { kind: 'ox', question: 'q' });
        await t.teacher(`/lessons/${LID}/polls/${pid}/close`, {});
        await t.teacher(`/lessons/${LID}/polls/${pid}/reveal`, {});
        assert.strictEqual(counts.hset || 0, 0); assert.strictEqual(counts.expire || 0, 0);
        assert.ok(t.redis.calls.evals.includes('class_poll_open')); assert.ok(t.redis.calls.evals.includes('class_poll_close'));
        void before; void LUA_OPEN; void LUA_CLOSE;
    } finally { t.srv.close(); }
});

test('활동 결과: 번호별 답과 그린 횟수는 그 반 선생님만, 번호를 넘긴 옛 주인 답은 새 주인에게 붙지 않는다', async () => {
    const t = await setup();
    try {
        const sid = n => `s${String(n).padStart(12, '0')}`;
        await t.fb.set(`class_rooms/${RID}/access/now`, { liveLid: LID, seats: { 3: { ver: 1, sid: sid(3) }, 4: { ver: 1, sid: 'snewowner0001' } } });
        const pid = await mk(t, { kind: 'choice', question: '고르세요', options: ['가', '나'] });
        await t.student(`/lessons/${LID}/polls/${pid}/answer`, { choice: 1 }, 3);
        await t.student(`/lessons/${LID}/polls/${pid}/answer`, { choice: 0 }, 4);   // 옛 주인의 sid 로 낸 답
        const { K } = require('../lib/shared/redis');
        await t.redis.hset(K.strokes(LID, 'person'), { 'shared/p1#0|n3': 4, [`${sid(3)}/p2#0|n3`]: 2, 'shared/p1#0|T': 9 });
        assert.deepStrictEqual((await (await t.teacher(`/lessons/${LID}/polls/${pid}/tally`, null, 'GET')).json()).nos, [3]);
        const a = await (await t.teacher(`/lessons/${LID}/activity`, null, 'GET')).json();
        assert.deepStrictEqual([a.polls.length, a.polls[0].answers, a.strokes], [1, { 3: 1 }, { 3: 6 }]);
        assert.strictEqual((await t.teacher(`/lessons/${LID}/activity`, null, 'GET', 't2')).status, 403);
        assert.strictEqual((await t.student(`/lessons/${LID}/activity`, null, 3, 'GET')).status, 401);
    } finally { t.srv.close(); }
});

test('감사 C M1: 죽은 요청이 남긴 내는 중 표시는 30초 뒤 다시 잡아 낼 수 있고, 그 전에는 409', async () => {
    const t = await setup();
    try {
        const { CLAIM_MS } = require('../lib/polls');
        const qid = 'qstuckstuckstuc';
        await t.fb.set(draftPath(LID, qid), { kind: 'ox', question: '맞나요?', options: ['O', 'X'], publishing: t.clock.t });
        await assert.rejects(publishDraft(t.fb, t.redis, LID, qid, () => t.clock.t + 1000), e => e.code === 'publishing');
        t.clock.t += CLAIM_MS;
        const out = await publishDraft(t.fb, t.redis, LID, qid, () => t.clock.t);
        assert.ok(out.pid); assert.strictEqual(out.existing, false);
        assert.strictEqual((await t.fb.get(draftPath(LID, qid))).publishing, null);
    } finally { t.srv.close(); }
});

test('감사 E L2: 활동 결과 판서 수는 지금 번호 주인의 것만(옛 주인 해시는 빼고)', async () => {
    const t = await setup();
    try {
        const U = require('../lib/shared/util'), { K } = require('../lib/shared/redis');
        await t.fb.set(`class_rooms/${RID}/access/now`, { liveLid: LID, seats: { 3: { ver: 2, sid: 'snewowner0003' } } });
        const h = sid => U.sha256('stroke:' + sid).slice(0, 12);
        await t.redis.hset(K.strokes(LID, 'person'), { [`shared/p1#0|n3.${h('soldowner0003')}`]: 7, [`shared/p1#0|n3.${h('snewowner0003')}`]: 2 });
        const a = await (await t.teacher(`/lessons/${LID}/activity`, null, 'GET')).json();
        assert.deepStrictEqual(a.strokes, { 3: 2 });
    } finally { t.srv.close(); }
});

test('정리한 보기가 겹치면 400: 앞뒤 빈칸과 보이지 않는 글자만 다른 보기도 같은 보기다(R4-20)', async () => {
    const { cleanQuestion } = require('../lib/polls');
    for (const options of [['사과', '사과'], ['사과', ' 사과 '], ['사과', '사\u200B과'], ['가나', '가나'.normalize('NFD')]]) {
        assert.throws(() => cleanQuestion({ kind: 'choice', question: 'q', options }), e => e.status === 400 && e.code === 'dup_options', JSON.stringify(options));
    }
    assert.deepStrictEqual(cleanQuestion({ kind: 'choice', question: 'q', options: ['사과', '배'] }).options, ['사과', '배']);
    const t = await setup();
    try {
        const r = await t.teacher(`/lessons/${LID}/polls`, { kind: 'choice', question: 'x', options: ['1', '2', ' 1'] });
        assert.strictEqual(r.status, 400); assert.strictEqual((await r.json()).error, 'dup_options');
    } finally { t.srv.close(); }
});
