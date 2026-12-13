'use strict';
// 다음 수업 준비함(사용자 결정 U-D3-2, lib/prep.js): 선생님만 담고 보고, 수업을 열면 그 수업의 plan 으로 옮겨진다.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { createFakeFb } = require('./fakes/fake-fb');
const { createFakeRedis } = require('./fakes/fake-redis');
const { createFakeAuth } = require('./fakes/fake-auth');
const { createFakeStorage } = require('./fakes/fake-storage');
const { CONSENT_VER } = require('../lib/rooms');
const prepLib = require('../lib/prep');

const RID = 'rabcdefghijk1', RID2 = 'rabcdefghijk2';
function webp(w, h) {
    const b = Buffer.alloc(30);
    b.write('RIFF', 0); b.writeUInt32LE(b.length - 8, 4); b.write('WEBPVP8X', 8); b.writeUInt32LE(10, 16);
    b.writeUIntLE(w - 1, 24, 3); b.writeUIntLE(h - 1, 27, 3);
    return b;
}
async function setup() {
    let t = Date.UTC(2026, 11, 14);
    const now = () => t, fb = createFakeFb({ now }), redis = createFakeRedis(), storage = createFakeStorage();
    for (const [rid, owner] of [[RID, 'u1'], [RID2, 'u9']]) {
        fb.docs.set(`class_rooms/${rid}`, { name: '반', owner, seats: 30 });
        fb.docs.set(`class_rooms/${rid}/access/now`, { liveLid: '', seats: { 3: { ver: 1, sid: 's3' } } });
    }
    for (const u of ['u1', 'u9']) fb.docs.set(`class_teachers/${u}`, { name: '선생님', consentVer: CONSENT_VER });
    const auth = createFakeAuth({ fb });
    const app = express(), deps = { fb, redis, auth, storage, now };
    for (const m of ['lessons', 'polls', 'plan', 'materials', 'prep']) app.use('/api', require('../lib/' + m).createRouter(deps));
    const srv = app.listen(0), base = `http://127.0.0.1:${srv.address().port}/api`;
    const call = async (method, path, { teacher = 'u1', student, body, img } = {}) => {
        const h = { 'Content-Type': img ? 'image/webp' : 'application/json' };
        if (student) h['X-Test-Student'] = [student.rid, student.no, student.sid, student.ver].join(':'); else if (teacher) h['X-Test-Teacher'] = teacher;
        const r = await fetch(base + path, { method, headers: h, body: img || (body ? JSON.stringify(body) : undefined) });
        const buf = Buffer.from(await r.arrayBuffer());
        let j = null; try { j = JSON.parse(buf.toString()); } catch { /* 그림 */ }
        return { status: r.status, body: j, buf };
    };
    const P = `/rooms/${RID}/prep`;
    // 준비함에 문서 하나(쪽 n장)를 다 올린다
    const doc = async (pages = 2) => {
        const aid = (await call('POST', `${P}/assets`, { body: { name: '분수.pdf', pages, kind: 'pdf' } })).body.assetId;
        for (let n = 1; n <= pages; n++) {
            assert.strictEqual((await call('PUT', `${P}/assets/${aid}/pages/${n}`, { img: webp(100 + n, 75) })).status, 200);
            await call('PUT', `${P}/assets/${aid}/pages/${n}?thumb=1`, { img: webp(32, 24) });
        }
        assert.strictEqual((await call('POST', `${P}/assets/${aid}/done`, { body: {} })).status, 200);
        return aid;
    };
    let ver = 0;
    const edit = async op => { const r = await call('POST', `${P}/plan`, { body: { ...op, baseVer: ver } }); if (r.status === 200) ver = r.body.plan.ver; return r; };
    return { fb, storage, call, P, doc, edit, add: ms => { t += ms; }, close: () => srv.close() };
}
const run = fn => async () => { const s = await setup(); try { await fn(s); } finally { s.close(); } };
const S3 = { rid: RID, no: 3, sid: 's3', ver: 1 };

test('준비함: 문서와 질문과 빈 칠판을 수업과 같은 편집으로 담는다', run(async s => {
    const aid = await s.doc(2);
    assert.ok(s.storage.objects.has(`class/${RID}/prep/${aid}/p1.webp`), 'Storage class/{rid}/prep/{assetId}/');
    assert.ok(s.fb.docs.has(`class_rooms/${RID}/prep/main/assets/${aid}`));
    const r1 = await s.edit({ op: 'add_pages', assetId: aid, pages: [1, 2] });
    assert.strictEqual(r1.status, 200); assert.strictEqual(r1.body.rid, RID);
    const q = await s.call('POST', `${s.P}/drafts`, { body: { op: 'create', kind: 'choice', question: '어느 것이 더 클까요?', options: ['1/2', '1/3'] } });
    assert.strictEqual(q.status, 201);
    assert.strictEqual((await s.edit({ op: 'add_question', qid: q.body.qid })).status, 200);
    const tab = await s.edit({ op: 'add_tab', name: '과학' });
    assert.strictEqual((await s.edit({ op: 'add_board', tab: tab.body.id })).status, 200);
    const g = await s.call('GET', `${s.P}/plan`);
    assert.strictEqual(g.status, 200);
    assert.deepStrictEqual(g.body.plan.items.map(x => x.kind), ['page', 'page', 'question', 'page']);
    assert.deepStrictEqual(g.body.plan.items.map(x => x.pageNo), [1, 2, 3, 4]);
    assert.deepStrictEqual(g.body.assets, [{ id: aid, name: '분수.pdf', pages: 2 }]);
    assert.strictEqual(g.body.step, null);
    assert.strictEqual((await s.call('GET', `${s.P}/drafts`)).body.drafts.length, 1);
    // 쪽 번호 그림(선생님 미리보기)
    const img = await s.call('GET', `${s.P}/pages/2`);
    assert.strictEqual(img.status, 200); assert.deepStrictEqual(img.buf, webp(102, 75));
    // 판 번호가 낡으면 409 와 최신 순서
    const stale = await s.call('POST', `${s.P}/plan`, { body: { op: 'add_board', baseVer: 0 } });
    assert.strictEqual(stale.status, 409); assert.strictEqual(stale.body.error, 'stale_plan'); assert.ok(stale.body.plan);
}));

test('준비함: 학생과 남의 반 선생님은 읽지도 쓰지도 못한다', run(async s => {
    const aid = await s.doc(1);
    await s.edit({ op: 'add_pages', assetId: aid, pages: [1] });
    for (const [m, p, body] of [['GET', `${s.P}/plan`], ['POST', `${s.P}/plan`, { op: 'add_board', baseVer: 1 }], ['GET', `${s.P}/drafts`],
        ['POST', `${s.P}/drafts`, { op: 'create', kind: 'ox', question: '?' }], ['GET', `${s.P}/pages/1`], ['GET', `${s.P}/assets/${aid}/pages/1`],
        ['POST', `${s.P}/assets`, { name: 'x', pages: 1, kind: 'pdf' }], ['GET', `${s.P}/library`]]) {
        assert.strictEqual((await s.call(m, p, { body, teacher: 'u9' })).status, 403, '남의 반 ' + m + ' ' + p);
        assert.ok((await s.call(m, p, { body, teacher: null, student: S3 })).status >= 401, '학생 ' + m + ' ' + p);
    }
}));

test('수업을 열면 준비함이 그 수업의 plan 으로 들어오고 준비함은 비워진다. 학생은 띄우기 전에는 못 본다', run(async s => {
    const aid = await s.doc(2);
    await s.edit({ op: 'add_pages', assetId: aid, pages: [1, 2] });
    const q = (await s.call('POST', `${s.P}/drafts`, { body: { op: 'create', kind: 'ox', question: '이해했나요?' } })).body.qid;
    await s.edit({ op: 'add_question', qid: q });
    const prepPlan = (await s.call('GET', `${s.P}/plan`)).body.plan;
    const open = await s.call('POST', `/rooms/${RID}/lessons`, { body: {} });
    assert.strictEqual(open.status, 201);
    assert.ok(open.body.lesson && open.body.lid, '응답 모양은 그대로(lid, lesson)');
    assert.deepStrictEqual(open.body.prep, { moved: 3, pages: 2, questions: 1, kept: false });
    const lid = open.body.lid;
    const lp = (await s.call('GET', `/lessons/${lid}/plan`)).body;
    assert.deepStrictEqual(lp.plan.items, prepPlan.items, '항목 id 와 쪽 번호까지 그대로');
    assert.deepStrictEqual(lp.assets, [{ id: aid, name: '분수.pdf', pages: 2 }]);
    assert.ok(s.storage.objects.has(`class/${RID}/${lid}/${aid}/p2.webp`), '쪽 그림은 수업 경로의 Storage 사본');
    assert.ok(s.storage.objects.has(`class/${RID}/${lid}/${aid}/t1.webp`), '미리보기도 사본');
    assert.strictEqual(s.fb.docs.get(`class_lessons/${lid}/assets/meta`).pages, 2, '수업 쪽 장부');
    // 준비함은 비워짐(문서와 파일)
    assert.strictEqual((await s.call('GET', `${s.P}/plan`)).body.plan.items.length, 0);
    assert.strictEqual([...s.storage.objects.keys()].filter(k => k.startsWith(`class/${RID}/prep/`)).length, 0);
    assert.strictEqual([...s.fb.docs.keys()].filter(k => k.startsWith(`class_rooms/${RID}/prep/`)).length, 0);
    // 학생: 띄우기 전에는 쪽을 못 받고, 띄운 뒤 받는다. 질문은 그 차례에 낸다
    assert.strictEqual((await s.call('GET', `/lessons/${lid}/pages/1`, { teacher: null, student: S3 })).status, 403);
    assert.strictEqual((await s.call('POST', `/lessons/${lid}/step`, { body: { stepId: lp.plan.items[0].id, baseVer: 0 } })).status, 200);
    const img = await s.call('GET', `/lessons/${lid}/pages/1`, { teacher: null, student: S3 });
    assert.strictEqual(img.status, 200); assert.deepStrictEqual(img.buf, webp(101, 75));
    const st = await s.call('POST', `/lessons/${lid}/step`, { body: { stepId: lp.plan.items[2].id, baseVer: 1 } });
    assert.strictEqual(st.status, 200); assert.ok(st.body.step.pid, '준비함에서 온 질문을 낸다');
    const ans = await s.call('POST', `/lessons/${lid}/polls/${st.body.step.pid}/answer`, { teacher: null, student: S3, body: { choice: 0 } });
    assert.strictEqual(ans.status, 200);
}));

test('준비함 남겨 두기: 수업에 들어오고 준비함도 그대로 남는다. 빈 준비함이면 prep 이 응답에 없다', run(async s => {
    const empty = await s.call('POST', `/rooms/${RID}/lessons`, { body: {} });
    assert.strictEqual(empty.status, 201); assert.strictEqual(empty.body.prep, undefined);
    await s.call('POST', `/lessons/${empty.body.lid}/close`, { body: {} });
    const aid = await s.doc(1);
    await s.edit({ op: 'add_pages', assetId: aid, pages: [1] });
    const open = await s.call('POST', `/rooms/${RID}/lessons`, { body: { keepPrep: true } });
    assert.strictEqual(open.status, 201); assert.strictEqual(open.body.prep.kept, true);
    assert.strictEqual((await s.call('GET', `/lessons/${open.body.lid}/plan`)).body.plan.items.length, 1);
    assert.strictEqual((await s.call('GET', `${s.P}/plan`)).body.plan.items.length, 1, '준비함은 남음');
    assert.ok(s.storage.objects.has(`class/${RID}/prep/${aid}/p1.webp`));
}));

test('덜 올라간 문서와 지운 질문은 옮기지 않는다. 옮기기가 실패하면 준비함은 그대로, 수업은 열린다', run(async s => {
    const aid = await s.doc(1);
    await s.edit({ op: 'add_pages', assetId: aid, pages: [1] });
    const q = (await s.call('POST', `${s.P}/drafts`, { body: { op: 'create', kind: 'ox', question: '지울 질문' } })).body.qid;
    await s.edit({ op: 'add_question', qid: q });
    await s.call('POST', `${s.P}/drafts`, { body: { op: 'delete', qid: q } });
    // 그림 파일이 사라진 경우: 옮기기 실패
    s.storage.objects.delete(`class/${RID}/prep/${aid}/p1.webp`);
    const bad = await s.call('POST', `/rooms/${RID}/lessons`, { body: {} });
    assert.strictEqual(bad.status, 201);
    assert.strictEqual(bad.body.prep.error, 'prep_failed');
    assert.strictEqual((await s.call('GET', `/lessons/${bad.body.lid}/plan`)).body.plan.items.length, 0, '수업에는 반쯤 들어오지 않는다');
    assert.strictEqual((await s.call('GET', `${s.P}/plan`)).body.plan.items.length, 2, '준비함은 그대로');
    // 그림을 되살리면 다음 수업에서 옮긴다(지운 질문은 빼고)
    await s.call('POST', `/lessons/${bad.body.lid}/close`, { body: {} });
    s.storage.objects.set(`class/${RID}/prep/${aid}/p1.webp`, { buf: webp(10, 10), contentType: 'image/webp' });
    const ok = await s.call('POST', `/rooms/${RID}/lessons`, { body: {} });
    assert.deepStrictEqual(ok.body.prep, { moved: 1, pages: 1, questions: 0, kept: false });
}));

test('이미 진행 중인 수업이 있으면(409) 준비함을 건드리지 않는다', run(async s => {
    const first = await s.call('POST', `/rooms/${RID}/lessons`, { body: {} });
    const aid = await s.doc(1);
    await s.edit({ op: 'add_pages', assetId: aid, pages: [1] });
    const again = await s.call('POST', `/rooms/${RID}/lessons`, { body: {} });
    assert.strictEqual(again.status, 409); assert.strictEqual(again.body.lid, first.body.lid);
    assert.strictEqual((await s.call('GET', `${s.P}/plan`)).body.plan.items.length, 1);
}));

test('지난 수업 문서를 준비함으로 가져온다(Storage 사본)', run(async s => {
    const L = (await s.call('POST', `/rooms/${RID}/lessons`, { body: {} })).body.lid;
    const aid = (await s.call('POST', `/lessons/${L}/assets`, { body: { name: '지난 자료', pages: 1, kind: 'pdf' } })).body.assetId;
    await s.call('PUT', `/lessons/${L}/assets/${aid}/pages/1`, { img: webp(50, 50) });
    await s.call('POST', `/lessons/${L}/assets/${aid}/done`, { body: {} });
    await s.call('POST', `/lessons/${L}/close`, { body: {} });
    const lib = await s.call('GET', `${s.P}/library`);
    assert.strictEqual(lib.status, 200); assert.strictEqual(lib.body.docs[0].assetId, aid);
    const cp = await s.call('POST', `${s.P}/assets/copy`, { body: { fromLid: L, assetId: aid } });
    assert.strictEqual(cp.status, 201);
    assert.ok(s.storage.objects.has(`class/${RID}/prep/${cp.body.assetId}/p1.webp`));
    assert.strictEqual((await s.edit({ op: 'add_pages', assetId: cp.body.assetId, pages: [1] })).status, 200);
}));

test('takePrep: 준비함이 없으면 아무것도 하지 않는다', async () => {
    const fb = createFakeFb();
    assert.strictEqual(await prepLib.takePrep({ fb, storage: createFakeStorage() }, RID, 'labcdefghijk1'), null);
});

// 옮기는 도중(쪽 그림 복사)에 fn 을 한 번 끼워 넣는다
function during(s, fn) {
    const real = s.storage.copy.bind(s.storage); let once = false, out;
    s.storage.copy = async (...a) => { if (!once) { once = true; out = await fn(); } return real(...a); };
    return () => out;
}
test('R3-1: 준비함을 다 옮기기 전에는 수업이 열리지 않는다(공개하지 않은 자료가 열린 수업에 덮이지 않게)', run(async s => {
    const aid = await s.doc(1);
    await s.edit({ op: 'add_pages', assetId: aid, pages: [1] });
    const mid = during(s, async () => ({ live: s.fb.docs.get(`class_rooms/${RID}/access/now`).liveLid, lessons: [...s.fb.docs.keys()].filter(k => /^class_lessons\/[^/]+$/.test(k)).length,
        again: await s.call('POST', `/rooms/${RID}/lessons`, { body: {} }) }));
    const open = await s.call('POST', `/rooms/${RID}/lessons`, { body: {} });
    assert.strictEqual(open.status, 201); assert.strictEqual(open.body.prep.moved, 1);
    assert.strictEqual(mid().live, ''); assert.strictEqual(mid().lessons, 0);
    assert.strictEqual(mid().again.status, 409); assert.strictEqual(mid().again.body.error, 'prep_moving', '다른 창은 빈 수업을 따로 열지 않는다');
}));
test('R3-2: 옮기는 동안 준비함 편집은 막히고, 끝나면 풀린다(남기기 포함). 죽은 표시는 저절로 풀린다', run(async s => {
    const aid = await s.doc(1);
    await s.edit({ op: 'add_pages', assetId: aid, pages: [1] });
    const q = { op: 'create', kind: 'ox', question: '늦은 질문' };
    const mid = during(s, async () => [await s.call('POST', `${s.P}/drafts`, { body: q }), await s.call('POST', `${s.P}/plan`, { body: { op: 'add_board', baseVer: 1 } }), await s.call('POST', `${s.P}/assets`, { body: { name: 'x', pages: 1, kind: 'pdf' } })]);
    const open = await s.call('POST', `/rooms/${RID}/lessons`, { body: { keepPrep: true } });
    assert.strictEqual(open.status, 201);
    for (const r of mid()) { assert.strictEqual(r.status, 409); assert.strictEqual(r.body.error, 'prep_moving'); }
    assert.strictEqual((await s.call('POST', `${s.P}/drafts`, { body: q })).status, 201, '끝나면 다시 쓸 수 있다');
    s.fb.docs.get(`class_rooms/${RID}/prep/main`).moving = Date.UTC(2026, 11, 14);
    assert.strictEqual((await s.call('POST', `${s.P}/drafts`, { body: q })).status, 409);
    s.add(91000);
    assert.strictEqual((await s.call('POST', `${s.P}/drafts`, { body: q })).status, 201);
}));
test('R3-1: 옮기는 사이 다른 수업이 열렸으면 409, 열지 못한 수업 쪽에 남는 것이 없고 준비함은 그대로', run(async s => {
    const aid = await s.doc(1);
    await s.edit({ op: 'add_pages', assetId: aid, pages: [1] });
    const L = 'lotherlesson1';
    during(s, async () => { s.fb.docs.set(`class_lessons/${L}`, { rid: RID, status: 'live', closeAt: Date.UTC(2026, 11, 15) }); s.fb.docs.get(`class_rooms/${RID}/access/now`).liveLid = L; });
    const r = await s.call('POST', `/rooms/${RID}/lessons`, { body: {} });
    assert.strictEqual(r.status, 409); assert.strictEqual(r.body.lid, L);
    assert.deepStrictEqual([...s.fb.docs.keys()].filter(k => k.startsWith('class_lessons/')), [`class_lessons/${L}`]);
    assert.ok([...s.storage.objects.keys()].every(k => k.startsWith(`class/${RID}/prep/`)));
    assert.strictEqual((await s.edit({ op: 'add_board' })).status, 200, '준비함은 풀려 있다');
}));
test('R3-6: 200쪽을 넣었다가 다 빼면 다시 200쪽을 넣을 수 있고, 막 올린 문서는 지우지 않는다', run(async s => {
    const put = (aid, pages) => { s.fb.docs.set(`class_rooms/${RID}/prep/main/assets/${aid}`, { name: 'x', pages, kind: 'pdf', status: 'ready', readyAt: Date.UTC(2026, 11, 14) }); s.storage.objects.set(`class/${RID}/prep/${aid}/p1.webp`, { buf: webp(9, 9), contentType: 'image/webp' }); };
    const A = 'aabcdefabcdefa', B = 'aabcdefabcdefb', all = Array.from({ length: 199 }, (_, i) => i + 1);
    put(A, 199); s.fb.docs.set(`class_rooms/${RID}/prep/main/assets/meta`, { pages: 200 });
    assert.strictEqual((await s.edit({ op: 'add_pages', assetId: A, pages: all })).status, 200);
    put(B, 1);   // 다른 창에서 막 올리고 아직 넣지 않은 문서
    assert.strictEqual((await s.edit({ op: 'remove_asset', assetId: A })).status, 200);
    assert.ok(!s.fb.docs.has(`class_rooms/${RID}/prep/main/assets/${A}`)); assert.ok(!s.storage.objects.has(`class/${RID}/prep/${A}/p1.webp`));
    assert.ok(s.fb.docs.has(`class_rooms/${RID}/prep/main/assets/${B}`)); assert.ok(s.storage.objects.has(`class/${RID}/prep/${B}/p1.webp`));
    assert.strictEqual(s.fb.docs.get(`class_rooms/${RID}/prep/main/assets/meta`).pages, 1);
    const r = await s.edit({ op: 'add_pages', assetId: B, pages: [1] });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.plan.items[0].pageNo, 1);
}));
test('R3 새 위험: 수업은 열렸는데 저장 답만 끊겨도 열린 수업의 자료를 지우지 않고, 연 것으로 답한다', run(async s => {
    const aid = await s.doc(1);
    await s.edit({ op: 'add_pages', assetId: aid, pages: [1] });
    const real = s.fb.runTransaction.bind(s.fb);
    s.fb.runTransaction = async fn => { const r = await real(fn); if (r && r.lid) throw Object.assign(new Error('끊김'), { status: 503, code: 'network' }); return r; };
    const open = await s.call('POST', `/rooms/${RID}/lessons`, { body: {} });
    s.fb.runTransaction = real;
    assert.strictEqual(open.status, 201);
    assert.strictEqual((await s.call('GET', `/lessons/${open.body.lid}/plan`)).body.plan.items.length, 1);
    assert.ok(s.storage.objects.has(`class/${RID}/${open.body.lid}/${aid}/p1.webp`));
}));
test('R3 새 위험: 저장이 안 됐으면 복사한 그림만 치우고 준비함은 그대로, 잠금도 풀린다', run(async s => {
    const aid = await s.doc(1);
    await s.edit({ op: 'add_pages', assetId: aid, pages: [1] });
    const real = s.fb.runTransaction.bind(s.fb);
    s.fb.runTransaction = fn => real(async tx => { const r = await fn(tx); if (r && r.lid) throw Object.assign(new Error('저장 안 됨'), { status: 503 }); return r; });
    const open = await s.call('POST', `/rooms/${RID}/lessons`, { body: {} });
    s.fb.runTransaction = real;
    assert.ok(open.status >= 500);
    assert.strictEqual([...s.fb.docs.keys()].filter(k => k.startsWith('class_lessons/')).length, 0, '주인 없는 수업 자료가 없다');
    assert.ok([...s.storage.objects.keys()].every(k => k.startsWith(`class/${RID}/prep/`)));
    assert.strictEqual((await s.edit({ op: 'add_board' })).status, 200);
}));
test('R3-2: 복사가 1분 반을 넘겨 잠금이 풀린 사이 고쳤으면, 늦은 요청은 409 로 물러나고 새 질문을 지우지 않는다', run(async s => {
    const aid = await s.doc(1);
    await s.edit({ op: 'add_pages', assetId: aid, pages: [1] });
    during(s, async () => { s.add(91000); assert.strictEqual((await s.edit({ op: 'add_board' })).status, 200); assert.strictEqual((await s.call('POST', `${s.P}/drafts`, { body: { op: 'create', kind: 'ox', question: '늦은 질문' } })).status, 201); });
    const open = await s.call('POST', `/rooms/${RID}/lessons`, { body: {} });
    assert.strictEqual(open.status, 409); assert.strictEqual(open.body.error, 'prep_moving');
    assert.strictEqual((await s.call('GET', `${s.P}/drafts`)).body.drafts.length, 1);
    assert.strictEqual((await s.call('GET', `${s.P}/plan`)).body.plan.items.length, 2);
    assert.strictEqual([...s.fb.docs.keys()].filter(k => k.startsWith('class_lessons/')).length, 0);
}));
test('R3-6: 차례로 빼도 쪽 수가 바로 돌아오고, 순서에 남은 문서와 아직 넣지 않은 문서는 그대로', run(async s => {
    const A = await s.doc(2), B = await s.doc(1), C = await s.doc(1);
    await s.edit({ op: 'add_pages', assetId: A, pages: [1, 2] }); await s.edit({ op: 'add_pages', assetId: B, pages: [1] });
    s.add(600000);
    const meta = () => s.fb.docs.get(`class_rooms/${RID}/prep/main/assets/meta`).pages;
    await s.edit({ op: 'remove_asset', assetId: A }); assert.strictEqual(meta(), 2);
    await s.edit({ op: 'remove_asset', assetId: B }); assert.strictEqual(meta(), 1);
    assert.ok(s.fb.docs.has(`class_rooms/${RID}/prep/main/assets/${C}`));
}));
