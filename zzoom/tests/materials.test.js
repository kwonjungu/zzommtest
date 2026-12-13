'use strict';
// 작업 줄 B: 자료 쪽 그림 올리기와 받기. 남의 반, 안 보여 준 쪽, 닫힌 수업, 크기와 형식, 순서까지 이어 본다(plan 라우터 함께).
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { createFakeFb } = require('./fakes/fake-fb');
const { createFakeRedis } = require('./fakes/fake-redis');
const { createFakeAuth } = require('./fakes/fake-auth');
const { createFakeStorage } = require('./fakes/fake-storage');
const M = require('../lib/materials');
const { CONSENT_VER } = require('../lib/rooms');

const RID = 'rabcdefghijk1', RID2 = 'rabcdefghijk2';
// 머리만 맞는 WebP(VP8X). 크기 확인용
function webp(w, h, extra = 0) {
    const b = Buffer.alloc(30 + extra);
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
    for (const m of ['lessons', 'plan', 'materials']) app.use('/api', require('../lib/' + m).createRouter(deps));
    const srv = app.listen(0), base = `http://127.0.0.1:${srv.address().port}/api`;
    const call = async (method, path, { teacher = 'u1', student, body, img, type = 'image/webp' } = {}) => {
        const h = { 'Content-Type': img ? type : 'application/json' };
        if (student) h['X-Test-Student'] = [student.rid, student.no, student.sid, student.ver].join(':'); else if (teacher) h['X-Test-Teacher'] = teacher;
        const r = await fetch(base + path, { method, headers: h, body: img || (body ? JSON.stringify(body) : undefined) });
        const buf = Buffer.from(await r.arrayBuffer());
        let j = null; try { j = JSON.parse(buf.toString()); } catch { /* 그림 */ }
        return { status: r.status, body: j, buf, type: r.headers.get('content-type'), cache: r.headers.get('cache-control') };
    };
    const lid = (await call('POST', `/rooms/${RID}/lessons`)).body.lid;
    const asset = async (pages = 2) => (await call('POST', `/lessons/${lid}/assets`, { body: { name: '자료', pages, kind: 'pdf' } })).body.assetId;
    return { fb, storage, call, lid, asset, add: ms => { t += ms; }, close: () => srv.close() };
}
const run = fn => async () => { const s = await setup(); try { await fn(s); } finally { s.close(); } };
const S3 = { rid: RID, no: 3, sid: 's3', ver: 1 };

test('올리기부터 학생에게 보이기까지: 보여 준 쪽만 학생이 받는다', run(async s => {
    const aid = await s.asset(2), up = `/lessons/${s.lid}/assets/${aid}`;
    assert.strictEqual((await s.call('PUT', `${up}/pages/1`, { img: webp(1000, 750) })).status, 200);
    assert.strictEqual((await s.call('PUT', `${up}/pages/1?thumb=1`, { img: webp(320, 240) })).status, 200);
    const early = await s.call('POST', `${up}/done`, { body: {} });
    assert.strictEqual(early.status, 409); assert.deepStrictEqual(early.body.missing, [2]);
    assert.strictEqual((await s.call('PUT', `${up}/pages/2`, { img: webp(800, 600) })).status, 200);
    assert.strictEqual((await s.call('POST', `${up}/done`, { body: {} })).status, 200);
    const p = (await s.call('POST', `/lessons/${s.lid}/plan`, { body: { op: 'add_pages', assetId: aid, pages: [1, 2], baseVer: 0 } })).body.plan;
    assert.strictEqual((await s.call('GET', `/lessons/${s.lid}/pages/1`, { student: S3 })).status, 403, '아직 안 보여 준 쪽');
    assert.strictEqual((await s.call('POST', `/lessons/${s.lid}/step`, { body: { stepId: p.items[0].id, baseVer: 0 } })).status, 200);
    const ok = await s.call('GET', `/lessons/${s.lid}/pages/1`, { student: S3 });
    assert.strictEqual(ok.status, 200); assert.strictEqual(ok.type, 'image/webp'); assert.match(ok.cache, /no-store/);
    assert.deepStrictEqual(ok.buf, webp(1000, 750));
    assert.strictEqual((await s.call('GET', `/lessons/${s.lid}/pages/2`, { student: S3 })).status, 403, '다음 쪽은 아직');
    assert.strictEqual((await s.call('GET', `/lessons/${s.lid}/pages/2`)).status, 200, '교사는 미리 본다');
    assert.strictEqual((await s.call('GET', `${up}/pages/1`, { teacher: null, student: S3 })).status >= 400, true, '학생은 순서 밖 자료 주소를 못 쓴다');
}));

test('다른 반 학생, 내보내진 학생, 닫힌 수업에는 그림을 주지 않는다', run(async s => {
    const aid = await s.asset(1), up = `/lessons/${s.lid}/assets/${aid}`;
    await s.call('PUT', `${up}/pages/1`, { img: webp(100, 100) }); await s.call('POST', `${up}/done`, { body: {} });
    const p = (await s.call('POST', `/lessons/${s.lid}/plan`, { body: { op: 'add_pages', assetId: aid, pages: [1], baseVer: 0 } })).body.plan;
    await s.call('POST', `/lessons/${s.lid}/step`, { body: { stepId: p.items[0].id, baseVer: 0 } });
    const path = `/lessons/${s.lid}/pages/1`;
    assert.strictEqual((await s.call('GET', path, { student: S3 })).status, 200);
    assert.strictEqual((await s.call('GET', path, { student: { ...S3, rid: RID2 } })).status >= 400, true);
    assert.strictEqual((await s.call('GET', path, { student: { ...S3, ver: 0 } })).status, 401);
    s.add(3 * 3600e3 + 1000);
    assert.strictEqual((await s.call('GET', path, { student: S3 })).status, 409);
}));

test('남의 반 교사와 로그인 안 한 사람은 올리지도 보지도 못한다', run(async s => {
    const aid = await s.asset(1);
    assert.strictEqual((await s.call('POST', `/lessons/${s.lid}/assets`, { teacher: 'u9', body: { name: 'x', pages: 1, kind: 'pdf' } })).status, 403);
    assert.strictEqual((await s.call('PUT', `/lessons/${s.lid}/assets/${aid}/pages/1`, { teacher: 'u9', img: webp(10, 10) })).status, 403);
    assert.strictEqual((await s.call('GET', `/lessons/${s.lid}/pages/1`, { teacher: 'u9' })).status, 403);
    assert.strictEqual((await s.call('PUT', `/lessons/${s.lid}/assets/${aid}/pages/1`, { teacher: null, img: webp(10, 10) })).status, 401);
    assert.strictEqual(s.storage.objects.size, 0);
}));

test('형식과 크기: WebP 아님 415, 긴 변 초과 400, 용량 초과 413, 다 올린 자료에 덮어쓰기 409, 200쪽 넘으면 거절', run(async s => {
    const aid = await s.asset(1), path = `/lessons/${s.lid}/assets/${aid}/pages/1`;
    assert.strictEqual((await s.call('PUT', path, { img: Buffer.from('<svg/>'.repeat(10)) })).status, 415);
    assert.strictEqual((await s.call('PUT', path, { img: webp(10, 10), type: 'image/png' })).status, 415);
    assert.strictEqual((await s.call('PUT', path, { img: webp(2001, 10) })).status, 400);
    assert.strictEqual((await s.call('PUT', path, { img: webp(10, 10, M.LIMIT.pageBytes) })).status, 413);
    assert.strictEqual((await s.call('PUT', path + '?thumb=1', { img: webp(10, 10, M.LIMIT.thumbBytes) })).status, 413);
    assert.strictEqual((await s.call('PUT', path.replace(/1$/, '2'), { img: webp(10, 10) })).status, 400);
    assert.strictEqual(s.storage.objects.size, 0);
    assert.strictEqual((await s.call('PUT', path, { img: webp(10, 10) })).status, 200);
    await s.call('POST', `/lessons/${s.lid}/assets/${aid}/done`, { body: {} });
    assert.strictEqual((await s.call('PUT', path, { img: webp(20, 20) })).status, 409);
    assert.strictEqual((await s.call('POST', `/lessons/${s.lid}/assets`, { body: { name: 'x', pages: 200, kind: 'pdf' } })).status, 409);
}));

test('쪽 그림을 동시에 올려도 받은 쪽 목록이 빠지지 않는다', run(async s => {
    const aid = await s.asset(8);
    const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => s.call('PUT', `/lessons/${s.lid}/assets/${aid}/pages/${i + 1}`, { img: webp(10, 10) })));
    assert.deepStrictEqual(rs.map(r => r.status), Array(8).fill(200));
    assert.deepStrictEqual(s.fb.docs.get(`class_lessons/${s.lid}/assets/${aid}`).got, [1, 2, 3, 4, 5, 6, 7, 8]);
}));

test('지난 수업 문서: 내 것만 목록에 나오고 사본을 만든다. 남의 문서, 지워진 파일, 200쪽 초과는 거절하고 흔적을 남기지 않는다', run(async s => {
    const put = async (pages) => {
        const aid = await s.asset(pages), up = `/lessons/${s.lid}/assets/${aid}`;
        for (let n = 1; n <= pages; n++) await s.call('PUT', `${up}/pages/${n}`, { img: webp(100 + n, 100) });
        await s.call('POST', `${up}/done`, { body: {} }); return aid;
    };
    const old = s.lid, aid = await put(2);
    await s.call('POST', `/lessons/${old}/close`, { body: {} });
    const lid = (await s.call('POST', `/rooms/${RID}/lessons`)).body.lid;
    const lib = (await s.call('GET', `/lessons/${lid}/library`)).body.docs;
    assert.deepStrictEqual(lib.map(d => [d.lid, d.assetId, d.pages]), [[old, aid, 2]]);
    const c = await s.call('POST', `/lessons/${lid}/assets/copy`, { body: { fromLid: old, assetId: aid } });
    assert.strictEqual(c.status, 201);
    assert.deepStrictEqual((await s.call('GET', `/lessons/${lid}/assets/${c.body.assetId}/pages/2`)).buf, webp(102, 100));
    const other = (await s.call('POST', `/rooms/${RID2}/lessons`, { teacher: 'u9' })).body.lid;
    assert.deepStrictEqual((await s.call('GET', `/lessons/${other}/library`, { teacher: 'u9' })).body.docs, []);
    assert.strictEqual((await s.call('POST', `/lessons/${other}/assets/copy`, { teacher: 'u9', body: { fromLid: old, assetId: aid } })).status, 404);
    s.storage.objects.delete(`class/${RID}/${old}/${aid}/p2.webp`);
    const before = s.storage.objects.size;
    assert.strictEqual((await s.call('POST', `/lessons/${lid}/assets/copy`, { body: { fromLid: old, assetId: aid } })).status, 404);
    assert.strictEqual(s.storage.objects.size, before);
    assert.strictEqual(s.fb.docs.get(`class_lessons/${lid}/assets/meta`).pages, 2);
    s.fb.docs.set(`class_lessons/${lid}/assets/meta`, { pages: 199 });
    assert.strictEqual((await s.call('POST', `/lessons/${lid}/assets/copy`, { body: { fromLid: old, assetId: aid } })).status, 409);
}));

test('L12 쪽 하나가 실패하면 진행 중 복사가 끝날 때까지 기다리고 뒤쪽 복사는 시작하지 않는다', async () => {
    let release, settled = false;
    const gate = new Promise(resolve => { release = resolve; });
    const calls = [];
    const st = { copy: async (from, to) => {
        calls.push([from, to]);
        if (from === 'old/p1.webp') throw Object.assign(new Error('원본이 사라졌어요'), { code: 'not_found', status: 404 });
        await gate;
        return true;
    } };
    const copying = M.copyPages(st, 9, (n, thumb) => `old/${thumb ? 't' : 'p'}${n}.webp`, (n, thumb) => `new/${thumb ? 't' : 'p'}${n}.webp`)
        .finally(() => { settled = true; });
    const failed = assert.rejects(copying, e => e.code === 'not_found');
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(calls.length, 16, '실패 전에 시작한 worker만 진행 중이어야 한다');
    assert.strictEqual(settled, false, '진행 중인 복사가 끝나기 전에는 거절을 돌려주지 않는다');
    release();
    await failed;
    assert.strictEqual(calls.length, 16, '실패가 알려진 뒤에는 대기 중인 쪽 복사를 더 시작하지 않는다');
});

test('L13 업로드를 취소하면 쪽 할당량과 이미 올린 그림을 돌려주고 두 번 정리해도 음수가 안 된다', run(async s => {
    const aid = await s.asset(3);
    const prefix = `class/${RID}/${s.lid}/${aid}/`;
    await s.call('PUT', `/lessons/${s.lid}/assets/${aid}/pages/1`, { img: webp(100, 100) });
    await s.call('PUT', `/lessons/${s.lid}/assets/${aid}/pages/1?thumb=1`, { img: webp(32, 32) });
    assert.strictEqual(s.fb.docs.get(`class_lessons/${s.lid}/assets/meta`).pages, 3);
    const cancelled = await s.call('DELETE', `/lessons/${s.lid}/assets/${aid}`);
    assert.strictEqual(cancelled.status, 200);
    assert.strictEqual(cancelled.body.releasedPages, 3);
    assert.strictEqual(s.fb.docs.get(`class_lessons/${s.lid}/assets/meta`).pages, 0);
    assert.strictEqual(s.fb.docs.get(`class_lessons/${s.lid}/assets/${aid}`).status, 'aborted');
    assert.strictEqual([...s.storage.objects.keys()].some(path => path.startsWith(prefix)), false);
    const again = await s.call('DELETE', `/lessons/${s.lid}/assets/${aid}`);
    assert.strictEqual(again.status, 200);
    assert.strictEqual(again.body.releasedPages, 0);
    assert.strictEqual(s.fb.docs.get(`class_lessons/${s.lid}/assets/meta`).pages, 0);
    const ready = await s.asset(200);
    assert.ok(ready, '반환된 쪽 할당량을 다시 쓸 수 있다');
    const readyPath = `class_lessons/${s.lid}/assets/${ready}`;
    s.fb.docs.set(readyPath, { ...s.fb.docs.get(readyPath), status: 'ready' });
    assert.strictEqual((await s.call('DELETE', `/lessons/${s.lid}/assets/${ready}`)).status, 409);
    assert.strictEqual(s.fb.docs.get(`class_lessons/${s.lid}/assets/meta`).pages, 200, '완성 자료의 쪽 수는 돌려주지 않는다');
    assert.strictEqual((await s.call('DELETE', `/lessons/${s.lid}/assets/${aid}`, { teacher: 'u9' })).status, 403);
}));

test('L13 업로드 실패 안내는 이미 완료한 쪽을 빼고 남은 쪽 수를 보여 준다', async () => {
    const { remainingPageCount } = await import('../public/material-upload.js');
    assert.strictEqual(remainingPageCount(8, 3), 5);
    assert.strictEqual(remainingPageCount(3, 3), 0);
    assert.strictEqual(remainingPageCount(3, 8), 0);
});

test('L13 저장소 정리 중 끊기면 quota는 아직 잡고 abort 재시도로 정리한다', run(async s => {
    const aid = await s.asset(2), path = `class_lessons/${s.lid}/assets/${aid}`;
    const originalRemove = s.storage.removePrefix.bind(s.storage);
    s.storage.removePrefix = async () => { throw Object.assign(new Error('저장소 연결 실패'), { status: 503 }); };
    const failed = await s.call('DELETE', `/lessons/${s.lid}/assets/${aid}`);
    assert.strictEqual(failed.status, 503);
    assert.strictEqual(s.fb.docs.get(path).status, 'aborting');
    assert.strictEqual(s.fb.docs.get(`class_lessons/${s.lid}/assets/meta`).pages, 2);
    s.storage.removePrefix = originalRemove;
    const retried = await s.call('DELETE', `/lessons/${s.lid}/assets/${aid}`);
    assert.strictEqual(retried.status, 200);
    assert.strictEqual(retried.body.releasedPages, 2);
    assert.strictEqual(s.fb.docs.get(`class_lessons/${s.lid}/assets/meta`).pages, 0);
}));
