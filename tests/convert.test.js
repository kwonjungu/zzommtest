'use strict';
// 수업 자료 변환(작업 줄 A, C-T03-1)의 순수 부분: 크기, 품질 낮추기, 쪽 목록, 가리기 사각형, 다시 시도, 한도 값.
// 실제 PDF, HWP, PPTX 그리기와 캔버스는 브라우저가 있어야 해서 여기서 돌리지 않는다(화면 실측 몫).
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { pathToFileURL } = require('url');
const fs = require('fs');
const crypto = require('crypto');
const load = f => import(pathToFileURL(path.join(__dirname, '..', 'public', f)).href);

test('크기: 긴 변 2000 이하, 키우지 않음, 세로 쪽', async () => {
    const { fitSize, THUMB_SIDE } = await load('material-upload.js');
    assert.deepStrictEqual(fitSize(4000, 3000), { w: 2000, h: 1500 });
    assert.deepStrictEqual(fitSize(3000, 4000), { w: 1500, h: 2000 });
    assert.deepStrictEqual(fitSize(800, 600), { w: 800, h: 600 });
    const r = fitSize(2001, 2000.4); assert.ok(r.w <= 2000 && r.h <= 2000);
    assert.deepStrictEqual(fitSize(2000, 1000, THUMB_SIDE), { w: 320, h: 160 });
    assert.deepStrictEqual(fitSize(0, 5), { w: 1, h: 5 });
});

test('품질: 1 MiB 안에 들 때까지 낮추고, 끝내 넘으면 ok false', async () => {
    const { encodeFitting, QUALITIES, PAGE_MAX_BYTES } = await load('material-upload.js');
    const seen = [];
    const enc = q => { seen.push(q); return { size: Math.round(3 * 1024 * 1024 * q) }; };   // 0.28 → 약 0.84 MiB
    const ok = await encodeFitting(enc, PAGE_MAX_BYTES);
    assert.strictEqual(ok.ok, true);
    assert.ok(ok.result.size <= PAGE_MAX_BYTES);
    assert.strictEqual(seen[0], QUALITIES[0], '가장 높은 품질부터');
    const bad = await encodeFitting(() => ({ size: 5 * 1024 * 1024 }), PAGE_MAX_BYTES);
    assert.strictEqual(bad.ok, false);
    assert.strictEqual(bad.lastSize, 5 * 1024 * 1024);
    const none = await encodeFitting(() => null, PAGE_MAX_BYTES);
    assert.strictEqual(none.ok, false);
});

test('쪽 목록: 실패한 쪽과 뺀 쪽을 빼고 1부터 다시 번호', async () => {
    const { buildPageList } = await load('material-upload.js');
    const pages = [{ blob: 1 }, { failed: true }, { blob: 3 }, { blob: 4 }, { blob: 5 }];
    assert.deepStrictEqual(buildPageList(pages, new Set([4])), [{ n: 1, src: 1 }, { n: 2, src: 3 }, { n: 3, src: 5 }]);
    assert.deepStrictEqual(buildPageList([{ failed: true }]), []);
});

test('가리기: 그림 안으로 자르고, 거꾸로 끈 사각형을 바로잡고, 작은 것은 버림', async () => {
    const { normalizeRects } = await load('material-upload.js');
    assert.deepStrictEqual(normalizeRects([{ x: 100, y: 100, w: -50, h: -40 }], 200, 200), [{ x: 50, y: 60, w: 50, h: 40 }]);
    assert.deepStrictEqual(normalizeRects([{ x: -20, y: -20, w: 60, h: 60 }], 200, 200), [{ x: 0, y: 0, w: 40, h: 40 }]);
    assert.deepStrictEqual(normalizeRects([{ x: 10, y: 10, w: 3, h: 300 }], 200, 200), []);
});

test('다시 시도: 일시 오류만, 4xx 는 바로 던지고 429 는 다시', async () => {
    const { withRetry } = await load('material-upload.js');
    const wait = async () => {};
    let n = 0;
    assert.strictEqual(await withRetry(async () => { if (++n < 3) throw Object.assign(new Error('x'), { status: 503 }); return 'ok'; }, { wait }), 'ok');
    n = 0;
    await assert.rejects(withRetry(async () => { n++; throw Object.assign(new Error('no'), { status: 403 }); }, { wait }));
    assert.strictEqual(n, 1);
    n = 0;
    await assert.rejects(withRetry(async () => { n++; throw Object.assign(new Error('busy'), { status: 429 }); }, { wait, tries: 3 }));
    assert.strictEqual(n, 3);
});

test('형식과 한도: 확장자 kind, 변환기 한도가 계약(1 MiB, 64 KiB, 2000px, 200쪽)과 같음', async () => {
    const { kindOf, PAGE_MAX_BYTES, THUMB_MAX_BYTES, LONG_SIDE, MAX_PAGES } = await load('material-upload.js');
    assert.strictEqual(kindOf('수업.PDF'), 'pdf'); assert.strictEqual(kindOf('a.hwpx'), 'hwpx');
    assert.strictEqual(kindOf('b.PPTX'), 'pptx'); assert.strictEqual(kindOf('c.jpg'), 'image'); assert.strictEqual(kindOf('d.docx'), '');
    const { LIMITS } = await load('convert/core.js');
    const { pageCaps, PAGE_MAX_BYTES: P2, THUMB_MAX_BYTES: T2 } = await load('convert/contract.js');
    assert.strictEqual(LIMITS.maxPageBytes, PAGE_MAX_BYTES); assert.strictEqual(LIMITS.maxThumbBytes, THUMB_MAX_BYTES);
    assert.strictEqual(LIMITS.longSide, LONG_SIDE); assert.strictEqual(LIMITS.maxPages, MAX_PAGES);
    assert.deepStrictEqual(pageCaps(200), { page: PAGE_MAX_BYTES, thumb: THUMB_MAX_BYTES });
    assert.strictEqual(P2, PAGE_MAX_BYTES); assert.strictEqual(T2, THUMB_MAX_BYTES);
});

test('변환기: 한 쪽이 실패해도 문서를 멈추지 않고 그 쪽만 failed, 취소 같은 오류는 그대로 던짐', async () => {
    const core = await load('convert/core.js');
    const out = { pages: [], thumbs: [] };
    core.failPage(out, 2, 'PDF_RENDER', 'x');
    assert.strictEqual(out.pages[0].failed, true); assert.strictEqual(out.thumbs[0], null);
    assert.strictEqual(core.isFatal(new core.ConvertError('ABORTED')), true);
    assert.strictEqual(core.isFatal(new core.ConvertError('PAGE_TOO_LARGE')), false);
});

test('vendor 사본: manifest 해시와 파일이 같다(쭘과 같은 고정본)', () => {
    const dir = path.join(__dirname, '..', 'public', 'vendor');
    const man = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).files;
    let checked = 0;
    for (const [f, sha] of Object.entries(man)) {
        if (!f.startsWith('pdfjs-dist-') && !f.startsWith('silurus-ooxml-')) continue;
        const b = fs.readFileSync(path.join(dir, f));
        assert.strictEqual(crypto.createHash('sha256').update(b).digest('hex'), sha, f);
        checked++;
    }
    assert.ok(checked > 100, String(checked));
});
