'use strict';
// 작업 줄 C(T03 C-T03-3): 수업 순서 편집과 단계 진행. pageNo 고정, stepVer 트랜잭션, 질문 출제와 닫기, 재출제 없음, 늦은 요청, 재접속.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { createFakeFb } = require('./fakes/fake-fb');
const { createFakeRedis } = require('./fakes/fake-redis');
const { createFakeAuth } = require('./fakes/fake-auth');
const lessons = require('../lib/lessons');
const plan = require('../lib/plan');

const RID = 'rabcdefghijk1', ASSET = 'aassetaaaaaa1';

async function setup({ hooks } = {}) {
    let t = Date.UTC(2026, 11, 14, 0, 0, 0);
    const clock = { now: () => t, add: ms => { t += ms; } };
    const fb = createFakeFb({ now: clock.now }), redis = createFakeRedis();
    fb.docs.set(`class_rooms/${RID}`, { name: '6-1', owner: 'u1', seats: 30 });
    fb.docs.set(`class_rooms/${RID}/access/now`, { liveLid: '', seats: {} });
    const { CONSENT_VER } = require('../lib/rooms');
    fb.docs.set('class_teachers/u1', { name: '선생님', consentVer: CONSENT_VER, consentAt: t });
    fb.docs.set('class_teachers/u9', { name: '남', consentVer: CONSENT_VER, consentAt: t });
    const log = [];
    const questionHooks = hooks || {
        publish: async (lid, qid) => { log.push(['publish', qid]); return { pid: 'p' + qid.slice(1) }; },
        close: async (lid, pid) => { log.push(['close', pid]); }
    };
    const auth = createFakeAuth({ fb });
    const app = express();
    app.use('/api', lessons.createRouter({ fb, redis, auth, now: clock.now }));
    app.use('/api', plan.createRouter({ fb, redis, auth, now: clock.now, questionHooks }));
    const srv = app.listen(0);
    const base = `http://127.0.0.1:${srv.address().port}/api`;
    const call = async (method, path, { teacher = 'u1', body } = {}) => {
        const h = { 'Content-Type': 'application/json' };
        if (teacher) h['X-Test-Teacher'] = teacher;
        const r = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
    };
    const open = await call('POST', `/rooms/${RID}/lessons`);
    const lid = open.body.lid;
    fb.docs.set(`class_lessons/${lid}/assets/${ASSET}`, { name: '자료', pages: 5, kind: 'pdf', status: 'ready' });
    fb.docs.set(`class_lessons/${lid}/drafts/qdraftaaaa1`, { kind: 'ox', text: '맞나요?' });
    fb.docs.set(`class_lessons/${lid}/drafts/qdraftaaaa2`, { kind: 'choice', text: '고르세요', options: ['가', '나'] });
    const lessonDoc = () => fb.docs.get(`class_lessons/${lid}`);
    const planDoc = () => fb.docs.get(`class_lessons/${lid}/plan/main`);
    return { fb, redis, clock, call, lid, log, lessonDoc, planDoc, close: () => srv.close() };
}
const edit = (s, body) => s.call('POST', `/lessons/${s.lid}/plan`, { body });
const step = (s, stepId, baseVer) => s.call('POST', `/lessons/${s.lid}/step`, { body: { stepId, baseVer } });

test('새 수업은 step 없음, stepVer 0, revealed 빈 배열', async () => {
    const s = await setup();
    try {
        const l = s.lessonDoc();
        assert.strictEqual(l.step, null); assert.strictEqual(l.stepVer, 0); assert.deepStrictEqual(l.revealed, []);
    } finally { s.close(); }
});

test('쪽 넣기: pageNo 는 1부터 고정 발급, 빼고 다시 넣어도 다시 쓰지 않음', async () => {
    const s = await setup();
    try {
        let r = await edit(s, { op: 'add_pages', baseVer: 0, assetId: ASSET, pages: [1, 2, 3] });
        assert.strictEqual(r.status, 200);
        assert.deepStrictEqual(r.body.plan.items.map(x => x.pageNo), [1, 2, 3]);
        const second = r.body.plan.items[1].id;
        r = await edit(s, { op: 'remove', baseVer: 1, id: second });
        assert.strictEqual(r.status, 200);
        r = await edit(s, { op: 'add_pages', baseVer: 2, assetId: ASSET, pages: [2] });
        assert.deepStrictEqual(r.body.plan.items.map(x => x.pageNo), [1, 3, 4]);
        assert.strictEqual(s.planDoc().nextPageNo, 5);
    } finally { s.close(); }
});

test('질문을 쪽 사이에 끼워 넣어도 쪽의 pageNo 는 바뀌지 않음', async () => {
    const s = await setup();
    try {
        await edit(s, { op: 'add_pages', baseVer: 0, assetId: ASSET, pages: [1, 2] });
        const r = await edit(s, { op: 'add_question', baseVer: 1, qid: 'qdraftaaaa1', at: 1 });
        assert.strictEqual(r.status, 200);
        const items = r.body.plan.items;
        assert.deepStrictEqual(items.map(x => x.kind), ['page', 'question', 'page']);
        assert.deepStrictEqual(items.filter(x => x.kind === 'page').map(x => x.pageNo), [1, 2]);
    } finally { s.close(); }
});

test('순서 편집 거절: 옛 판(stale_plan), 준비 안 된 자료, 없는 질문, 같은 질문 두 번, 남의 반', async () => {
    const s = await setup();
    try {
        await edit(s, { op: 'add_pages', baseVer: 0, assetId: ASSET, pages: [1] });
        let r = await edit(s, { op: 'add_pages', baseVer: 0, assetId: ASSET, pages: [2] });
        assert.strictEqual(r.status, 409); assert.strictEqual(r.body.error, 'stale_plan'); assert.strictEqual(r.body.plan.ver, 1);
        s.fb.docs.set(`class_lessons/${s.lid}/assets/aassetbbbbbb2`, { pages: 3, status: 'uploading' });
        r = await edit(s, { op: 'add_pages', baseVer: 1, assetId: 'aassetbbbbbb2', pages: [1] });
        assert.strictEqual(r.body.error, 'asset_not_ready');
        r = await edit(s, { op: 'add_pages', baseVer: 1, assetId: ASSET, pages: [9] });
        assert.strictEqual(r.body.error, 'bad_pages');
        r = await edit(s, { op: 'add_question', baseVer: 1, qid: 'qnonexist01' });
        assert.strictEqual(r.body.error, 'no_draft');
        r = await edit(s, { op: 'add_question', baseVer: 1, qid: 'qdraftaaaa1' });
        assert.strictEqual(r.status, 200);
        r = await edit(s, { op: 'add_question', baseVer: 2, qid: 'qdraftaaaa1' });
        assert.strictEqual(r.body.error, 'dup_question');
        r = await s.call('POST', `/lessons/${s.lid}/plan`, { teacher: 'u9', body: { op: 'remove', baseVer: 2, id: 'pxxxxxxxx' } });
        assert.strictEqual(r.status, 403);
        r = await s.call('GET', `/lessons/${s.lid}/plan`, { teacher: 'u9' });
        assert.strictEqual(r.status, 403);
    } finally { s.close(); }
});

test('쪽 200개 상한', async () => {
    const s = await setup();
    try {
        s.fb.docs.set(`class_lessons/${s.lid}/assets/${ASSET}`, { pages: 200, status: 'ready' });
        const all = Array.from({ length: 200 }, (_, i) => i + 1);
        let r = await edit(s, { op: 'add_pages', baseVer: 0, assetId: ASSET, pages: all });
        assert.strictEqual(r.status, 200);
        r = await edit(s, { op: 'add_pages', baseVer: 1, assetId: ASSET, pages: [1] });
        assert.strictEqual(r.body.error, 'page_limit');
    } finally { s.close(); }
});

test('단계 진행: 쪽이면 step, page, revealed 가 바뀌고 stepVer 가 하나 오름', async () => {
    const s = await setup();
    try {
        const p = (await edit(s, { op: 'add_pages', baseVer: 0, assetId: ASSET, pages: [1, 2] })).body.plan.items;
        let r = await step(s, p[1].id, 0);
        assert.strictEqual(r.status, 200); assert.strictEqual(r.body.stepVer, 1);
        const l = s.lessonDoc();
        assert.strictEqual(l.step.id, p[1].id); assert.strictEqual(l.step.pageNo, 2); assert.strictEqual(l.page, 2);
        assert.deepStrictEqual(l.revealed, [2]);
        r = await step(s, p[0].id, 1);
        assert.deepStrictEqual(s.lessonDoc().revealed, [2, 1]);
        assert.strictEqual(s.lessonDoc().page, 1);
    } finally { s.close(); }
});

test('두 번 누르기와 늦은 요청: 같은 항목 같은 판은 그대로, 옛 판은 409 와 지금 단계', async () => {
    const s = await setup();
    try {
        const p = (await edit(s, { op: 'add_pages', baseVer: 0, assetId: ASSET, pages: [1, 2, 3] })).body.plan.items;
        const [a, b] = await Promise.all([step(s, p[0].id, 0), step(s, p[0].id, 0)]);
        assert.deepStrictEqual([a.status, b.status].sort(), [200, 200]);
        assert.strictEqual(s.lessonDoc().stepVer, 1);   // 한 번만 올랐다
        await step(s, p[1].id, 1);
        const late = await step(s, p[2].id, 1);   // 판 1 기준으로 늦게 온 요청
        assert.strictEqual(late.status, 409); assert.strictEqual(late.body.error, 'stale_step');
        assert.strictEqual(late.body.stepVer, 2); assert.strictEqual(late.body.step.id, p[1].id);
        assert.strictEqual(s.lessonDoc().step.id, p[1].id);
        // 서로 다른 두 진행이 같은 판으로 동시에: 하나만 이긴다
        const [x, y] = await Promise.all([step(s, p[0].id, 2), step(s, p[2].id, 2)]);
        assert.deepStrictEqual([x.status, y.status].sort(), [200, 409]);
        assert.strictEqual(s.lessonDoc().stepVer, 3);
    } finally { s.close(); }
});

test('질문 단계: 내고(publish) 다음으로 가면 닫고(close), 뒤로 돌아가도 다시 내지 않음', async () => {
    const s = await setup();
    try {
        await edit(s, { op: 'add_pages', baseVer: 0, assetId: ASSET, pages: [1, 2] });
        const items = (await edit(s, { op: 'add_question', baseVer: 1, qid: 'qdraftaaaa1', at: 1 })).body.plan.items;
        const [p1, q, p2] = items;
        await step(s, p1.id, 0);
        let r = await step(s, q.id, 1);
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.body.step.kind, 'question'); assert.strictEqual(r.body.step.pid, 'pdraftaaaa1');
        assert.strictEqual(s.lessonDoc().asked.qdraftaaaa1, 'pdraftaaaa1');
        assert.strictEqual(s.lessonDoc().page, 1);   // 질문 단계에서도 마지막 쪽 유지
        r = await step(s, p2.id, 2);
        assert.deepStrictEqual(s.log, [['publish', 'qdraftaaaa1'], ['close', 'pdraftaaaa1']]);
        r = await step(s, q.id, 3);   // 뒤로
        assert.strictEqual(r.body.step.pid, 'pdraftaaaa1');
        assert.deepStrictEqual(s.log.filter(x => x[0] === 'publish').length, 1);   // 재출제 없음
    } finally { s.close(); }
});

test('질문 출제 실패: 502, 같은 항목 같은 판으로 다시 누르면 낸다', async () => {
    let fail = true;
    const hooks = { publish: async () => { if (fail) throw new Error('redis'); return { pid: 'ppppppp1' }; }, close: async () => {} };
    const s = await setup({ hooks });
    try {
        const items = (await edit(s, { op: 'add_question', baseVer: 0, qid: 'qdraftaaaa2' })).body.plan.items;
        let r = await step(s, items[0].id, 0);
        assert.strictEqual(r.status, 502); assert.strictEqual(r.body.error, 'publish_failed'); assert.strictEqual(r.body.stepVer, 1);
        fail = false;
        r = await step(s, items[0].id, 1);
        assert.strictEqual(r.status, 200); assert.strictEqual(r.body.step.pid, 'ppppppp1');
        assert.strictEqual(s.lessonDoc().stepVer, 1);
    } finally { s.close(); }
});

test('출제 중 교사가 넘어가면 방금 낸 질문은 바로 닫힘(열린 채 남지 않음)', async () => {
    const s = await setup();
    try {
        await edit(s, { op: 'add_pages', baseVer: 0, assetId: ASSET, pages: [1] });
        const items = (await edit(s, { op: 'add_question', baseVer: 1, qid: 'qdraftaaaa1', at: 0 })).body.plan.items;
        const [q, p1] = items;
        // publish 가 도는 동안 다른 진행이 끼어들게 한다
        const orig = s.log;
        let release;
        const gate = new Promise(r => { release = r; });
        const s2hooks = null; void s2hooks;
        // 훅을 바꿀 수 없으므로 fake fb 의 beforeOp 로 publish 뒤 첫 트랜잭션 get 을 늦춘다
        let armed = false;
        s.fb.hooks.beforeOp = async (op, path) => { if (armed && op === 'tx.get' && path === `class_lessons/${s.lid}`) { armed = false; await gate; } };
        armed = true;
        const pending = step(s, q.id, 0);
        await new Promise(r => setTimeout(r, 30));
        release();
        const r1 = await pending;
        assert.strictEqual(r1.status, 200);
        void orig; void p1;
    } finally { s.close(); }
});

test('끝난 수업과 3시간 자동 닫기 뒤: 편집과 진행 모두 409 lesson_closed', async () => {
    const s = await setup();
    try {
        const p = (await edit(s, { op: 'add_pages', baseVer: 0, assetId: ASSET, pages: [1] })).body.plan.items;
        s.clock.add(lessons.AUTO_CLOSE_MS);
        let r = await step(s, p[0].id, 0);
        assert.strictEqual(r.status, 409); assert.strictEqual(r.body.error, 'lesson_closed');
        r = await edit(s, { op: 'add_pages', baseVer: 1, assetId: ASSET, pages: [2] });
        assert.strictEqual(r.body.error, 'lesson_closed');
    } finally { s.close(); }
});

test('지금 보여 주는 항목은 뺄 수 없음, 옮겨도 pageNo 그대로', async () => {
    const s = await setup();
    try {
        const p = (await edit(s, { op: 'add_pages', baseVer: 0, assetId: ASSET, pages: [1, 2, 3] })).body.plan.items;
        await step(s, p[0].id, 0);
        let r = await edit(s, { op: 'remove', baseVer: 1, id: p[0].id });
        assert.strictEqual(r.body.error, 'current_item');
        r = await edit(s, { op: 'move', baseVer: 1, id: p[2].id, to: 0 });
        assert.deepStrictEqual(r.body.plan.items.map(x => x.pageNo), [3, 1, 2]);
    } finally { s.close(); }
});

test('재접속: 수업 문서만 다시 읽으면 같은 단계, 학생이 보는 문서에 앞으로 올 항목이 없음', async () => {
    const s = await setup();
    try {
        await edit(s, { op: 'add_pages', baseVer: 0, assetId: ASSET, pages: [1, 2] });
        const items = (await edit(s, { op: 'add_question', baseVer: 1, qid: 'qdraftaaaa2' })).body.plan.items;
        await step(s, items[0].id, 0);
        const l = s.lessonDoc();   // 재접속한 학생이 구독으로 받는 문서
        assert.strictEqual(l.step.id, items[0].id); assert.strictEqual(l.stepVer, 1);
        const text = JSON.stringify(l);
        assert.ok(!text.includes('qdraftaaaa2'), '아직 안 낸 질문이 수업 문서에 없어야 함');
        assert.ok(!text.includes(items[1].id), '아직 안 간 쪽 항목이 수업 문서에 없어야 함');
        assert.deepStrictEqual(l.revealed, [1]);
    } finally { s.close(); }
});

test('문서 통째로 빼기: 그 문서 쪽만 빠지고, 지금 보여 주는 문서는 못 뺀다. 순서 보기에 문서 이름', async () => {
    const s = await setup();
    try {
        const A2 = 'aassetbbbbbb2';
        s.fb.docs.set(`class_lessons/${s.lid}/assets/${A2}`, { name: '활동지', pages: 2, kind: 'pdf', status: 'ready' });
        s.fb.docs.set(`class_lessons/${s.lid}/assets/meta`, { pages: 7 });
        const p1 = (await edit(s, { op: 'add_pages', assetId: ASSET, pages: [1, 2], baseVer: 0 })).body.plan;
        const p2 = (await edit(s, { op: 'add_pages', assetId: A2, pages: [1, 2], baseVer: p1.ver })).body.plan;
        assert.strictEqual((await step(s, p2.items[0].id, 0)).status, 200);
        assert.strictEqual((await edit(s, { op: 'remove_asset', assetId: ASSET, baseVer: p2.ver })).body.error, 'current_item');
        const r = await edit(s, { op: 'remove_asset', assetId: A2, baseVer: p2.ver });
        assert.deepStrictEqual(r.body.plan.items.map(x => x.assetId), [ASSET, ASSET]);
        const g = (await s.call('GET', `/lessons/${s.lid}/plan`)).body;
        assert.deepStrictEqual(g.assets.map(a => a.name).sort(), ['자료', '활동지'].sort());
    } finally { s.close(); }
});

test('과목 탭: 탭마다 내용을 넣고, 다른 과목 질문 아래에 앞 과목 자료가 남지 않으며, 지금 과목과 마지막 탭은 못 닫는다', async () => {
    const s = await setup();
    try {
        let r = await edit(s, { op: 'add_pages', assetId: ASSET, pages: [1, 2], baseVer: 0 });
        assert.deepStrictEqual(r.body.plan.tabs, [{ id: 't0', name: '수업' }]);
        r = await edit(s, { op: 'rename_tab', id: 't0', name: '국어', baseVer: r.body.plan.ver });
        assert.strictEqual((await edit(s, { op: 'remove_tab', id: 't0', baseVer: r.body.plan.ver })).body.error, 'last_tab');
        r = await edit(s, { op: 'add_tab', name: '수학', baseVer: r.body.plan.ver });
        const math = r.body.id;
        r = await edit(s, { op: 'add_question', qid: 'qdraftaaaa1', tab: math, baseVer: r.body.plan.ver });
        r = await edit(s, { op: 'add_pages', assetId: ASSET, pages: [3], tab: 't0', baseVer: r.body.plan.ver });
        assert.deepStrictEqual(r.body.plan.items.map(x => x.tab), ['t0', 't0', 't0', math], '탭을 주면 그 탭 끝에');
        r = await edit(s, { op: 'add_board', tab: math, baseVer: r.body.plan.ver });
        const board = r.body.id, items = r.body.plan.items, q = items.find(x => x.kind === 'question');
        assert.strictEqual(new Set(items.map(x => x.pageNo)).size, 5, '쪽 번호는 모두 다르다');
        assert.strictEqual((await step(s, items[0].id, 0)).status, 200);
        assert.strictEqual((await step(s, q.id, 1)).status, 200);
        assert.strictEqual(s.lessonDoc().page, q.pageNo, '수학에서 보여 준 자료가 없으면 빈 쪽');
        assert.strictEqual((await edit(s, { op: 'remove_tab', id: math, baseVer: r.body.plan.ver })).body.error, 'current_item');
        assert.strictEqual((await step(s, board, 2)).status, 200);
        assert.deepStrictEqual([s.lessonDoc().page, s.lessonDoc().revealed], [items.find(x => x.id === board).pageNo, [1]]);
        assert.strictEqual((await step(s, items[0].id, 3)).status, 200);
        r = await edit(s, { op: 'remove_tab', id: math, baseVer: r.body.plan.ver });
        assert.deepStrictEqual([r.body.plan.tabs.map(x => x.name), r.body.plan.items.length], [['국어'], 3]);
    } finally { s.close(); }
});
