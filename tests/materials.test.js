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

// ---- L13 실패한 업로드의 쪽 할당 ----
const assetKeys = (s, lid = s.lid) => [...s.fb.docs.keys()].filter(k => k.startsWith(`class_lessons/${lid}/assets/a`));
const usedPages = s => s.fb.docs.get(`class_lessons/${s.lid}/assets/meta`).pages;
const MIN = 60000;

test('L13: 올리다 실패해 같은 파일을 바로 다시 올리면, 자리가 모자랄 때 앞서 멈춘 것을 치우고 받아 준다', run(async s => {
    const reg = (b = {}) => s.call('POST', `/lessons/${s.lid}/assets`, { body: { name: '큰 자료', pages: 120, kind: 'pdf', ...b } });
    const a = (await reg()).body.assetId, up = `/lessons/${s.lid}/assets/${a}`;
    await s.call('PUT', `${up}/pages/1`, { img: webp(10, 10) });
    await s.call('PUT', `${up}/pages/1?thumb=1`, { img: webp(10, 10) });
    // 다른 파일은 지금 올리는 중일 수 있으니 남을 밀어내지 못한다. 남은 쪽 수를 알려 준다
    const other = await reg({ name: '다른 자료' });
    assert.strictEqual(other.status, 409); assert.strictEqual(other.body.left, 80); assert.match(other.body.message, /80쪽 남/);
    const again = await reg();
    assert.strictEqual(again.status, 201, JSON.stringify(again.body)); assert.strictEqual(again.body.left, 80);
    assert.strictEqual(usedPages(s), 120, '두 번 세지 않는다');
    assert.deepStrictEqual(assetKeys(s), [`class_lessons/${s.lid}/assets/${again.body.assetId}`]);
    assert.strictEqual(s.storage.objects.size, 0, '멈춘 것의 쪽 그림도 지운다');
    // 치운 자료에 늦게 온 쪽은 받지 않고 파일도 남기지 않는다
    assert.ok([404, 409].includes((await s.call('PUT', `${up}/pages/2`, { img: webp(10, 10) })).status));
    assert.strictEqual(s.storage.objects.size, 0);
}));

test('L13: 10분 넘게 멈춘 업로드는 새로 올릴 때 치우고, 계속 올라오는 것과 다 올린 것은 건드리지 않는다', run(async s => {
    const ready = await s.asset(1);
    await s.call('PUT', `/lessons/${s.lid}/assets/${ready}/pages/1`, { img: webp(10, 10) });
    await s.call('POST', `/lessons/${s.lid}/assets/${ready}/done`, { body: {} });
    const dead = await s.asset(90), live = await s.asset(50);
    s.add(8 * MIN);
    assert.strictEqual((await s.call('PUT', `/lessons/${s.lid}/assets/${live}/pages/1`, { img: webp(10, 10) })).status, 200);
    s.add(3 * MIN);   // dead 는 11분째, live 는 3분째
    const next = await s.call('POST', `/lessons/${s.lid}/assets`, { body: { name: '새 자료', pages: 100, kind: 'pdf' } });
    assert.strictEqual(next.status, 201, JSON.stringify(next.body));
    assert.strictEqual(usedPages(s), 1 + 50 + 100);
    assert.deepStrictEqual(assetKeys(s).map(k => k.split('/').pop()).sort(), [ready, live, next.body.assetId].sort());
    assert.ok(!assetKeys(s).some(k => k.endsWith(dead)));
}));

test('L13: 파일을 못 지우면 할당만 한 번 돌려주고, 문서는 남겨 다음에 다시 지운다', run(async s => {
    const dead = await s.asset(1), path = `class_lessons/${s.lid}/assets/${dead}`;
    await s.call('PUT', `/lessons/${s.lid}/assets/${dead}/pages/1`, { img: webp(10, 10) });
    s.add(11 * MIN);
    const rm = s.storage.remove; s.storage.remove = async () => { throw Object.assign(new Error('x'), { status: 503 }); };
    assert.ok(await s.asset(10)); assert.strictEqual(usedPages(s), 10);
    assert.strictEqual(s.fb.docs.get(path).status, 'dropped');
    assert.strictEqual((await s.call('POST', `/lessons/${s.lid}/assets/${dead}/done`, { body: {} })).body.error, 'upload_dropped', '쪽이 다 왔어도 치운 자료는 다 올림으로 바꿀 수 없다');
    s.storage.remove = rm;
    assert.ok(await s.asset(5)); assert.strictEqual(usedPages(s), 15, '두 번 돌려주지 않는다');
    assert.ok(!s.fb.docs.has(path)); assert.strictEqual(s.storage.objects.size, 0);
}));

test('L13: 쪽을 저장하는 사이 치워진 자료의 그림은 남기지 않는다', run(async s => {
    const aid = await s.asset(2), path = `class_lessons/${s.lid}/assets/${aid}`, put = s.storage.put;
    s.storage.put = async (...a) => { await put(...a); s.fb.docs.delete(path); };
    assert.strictEqual((await s.call('PUT', `/lessons/${s.lid}/assets/${aid}/pages/1`, { img: webp(10, 10) })).status, 409);
    assert.strictEqual(s.storage.objects.size, 0);
}));

test('L13: 자리가 모자라도 다른 선생님 것이나 사본을 만드는 중인 같은 이름 자료는 치우지 않는다', run(async s => {
    const base = { name: '큰 자료', pages: 60, kind: 'pdf', status: 'uploading', got: [], thumbs: [], at: Date.UTC(2026, 11, 14) };
    s.fb.docs.set(`class_lessons/${s.lid}/assets/meta`, { pages: 180 });
    s.fb.docs.set(`class_lessons/${s.lid}/assets/acopycopycopy1`, { ...base, by: 'u1', copy: true });
    s.fb.docs.set(`class_lessons/${s.lid}/assets/aotherother111`, { ...base, by: 'u2' });
    const r = await s.call('POST', `/lessons/${s.lid}/assets`, { body: { name: '큰 자료', pages: 60, kind: 'pdf' } });
    assert.strictEqual(r.status, 409); assert.strictEqual(r.body.left, 20);
    assert.strictEqual(assetKeys(s).length, 2); assert.strictEqual(usedPages(s), 180);
}));

// ---- L12 지난 수업 문서 사본 실패 ----
// 쪽이 많은 문서가 있는 지난 수업과 새 수업. copy 는 쪽마다 조금 걸리게 해 실제처럼 겹치게 한다
async function copySetup(s, pages = 60) {
    const old = s.lid, aid = 'aoldoldoldold', dir = `class/${RID}/${old}/${aid}/`;
    s.fb.docs.set(`class_lessons/${old}/assets/${aid}`, { name: '옛 문서', pages, kind: 'pdf', status: 'ready', at: 1 });
    for (let n = 1; n <= pages; n++) for (const k of ['p', 't']) await s.storage.put(`${dir}${k}${n}.webp`, webp(10, 10), 'image/webp');
    await s.call('POST', `/lessons/${old}/close`, { body: {} });
    s.lid = (await s.call('POST', `/rooms/${RID}/lessons`)).body.lid;
    const real = s.storage.copy, st = { calls: 0, running: 0, dir };
    s.storage.copy = async (a, b) => { st.calls++; st.running++; try { await new Promise(r => setTimeout(r, 5 + (st.calls % 7) * 5)); return await real(a, b); } finally { st.running--; } };
    st.go = () => s.call('POST', `/lessons/${s.lid}/assets/copy`, { body: { fromLid: old, assetId: aid } });
    st.left = () => [...s.storage.objects.keys()].filter(k => k.startsWith(`class/${RID}/${s.lid}/`));
    return st;
}
const settle = () => new Promise(r => setTimeout(r, 120));

test('L12: 사본을 만들다 한 쪽이 실패하면 남은 복사를 멈추고, 하던 복사가 끝난 뒤 정리해 그림을 남기지 않는다', run(async s => {
    const c = await copySetup(s);
    s.storage.objects.delete(`${c.dir}p3.webp`);
    const r = await c.go();
    assert.strictEqual(r.status, 404); assert.strictEqual(r.body.error, 'no_file');
    assert.strictEqual(c.running, 0, '응답한 뒤에도 복사가 돌고 있다');
    assert.ok(c.calls <= 40, `120번 가운데 ${c.calls}번 복사함`);
    await settle();
    assert.deepStrictEqual(c.left(), []); assert.deepStrictEqual(assetKeys(s), []); assert.strictEqual(usedPages(s), 0);
}));

test('L12: 정리하다 파일을 못 지우면 할당은 돌려주고, 문서를 남겨 다음에 지운다', run(async s => {
    const c = await copySetup(s, 20), rm = s.storage.remove;
    s.storage.objects.delete(`${c.dir}p20.webp`);
    s.storage.remove = async () => { throw Object.assign(new Error('x'), { status: 503 }); };
    assert.strictEqual((await c.go()).status, 404);
    assert.strictEqual(usedPages(s), 0);
    assert.ok(c.left().length > 0);
    assert.deepStrictEqual(assetKeys(s).map(k => s.fb.docs.get(k).status), ['dropped']);
    s.storage.remove = rm;
    assert.strictEqual((await s.call('POST', `/lessons/${s.lid}/assets`, { body: { name: '새 자료', pages: 1, kind: 'pdf' } })).status, 201);
    assert.deepStrictEqual(c.left(), []); assert.strictEqual(usedPages(s), 1); assert.strictEqual(assetKeys(s).length, 1);
}));

test('L12: copyPages 는 처음 난 오류를 던지고, 성공하면 미리보기 번호를 돌려준다(준비함 옮기기와 함께 씀)', async () => {
    let running = 0;
    const st = { copy: async from => { running++; await new Promise(r => setTimeout(r, from === 'p1' ? 1 : 20)); running--; if (from === 'p1') throw new Error('첫 오류'); if (from === 'p5') throw new Error('나중 오류'); return from !== 't2'; } };
    await assert.rejects(M.copyPages(st, 30, (n, t) => (t ? 't' : 'p') + n, () => 'x'), /첫 오류/);
    assert.strictEqual(running, 0);
    assert.deepStrictEqual(await M.copyPages({ copy: async from => from !== 't2' }, 4, (n, t) => (t ? 't' : 'p') + n, () => 'x'), [1, 3, 4]);
});
