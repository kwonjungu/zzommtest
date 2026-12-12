// 수업 자료 올리기(교사 화면, 작업 줄 A, 아스트라 T03 C-T03-1, D-T03-1, D-T03-3)
//
// 교사 기기에서 PDF, 이미지, PPTX, HWP, HWPX 를 쪽 그림(WebP, 긴 변 2000px 이하, 한 쪽 1 MiB 이하)과
// 미리보기(320px, 64 KiB 이하)로 바꾼 뒤, 교사가 쪽을 확인하고 빼거나 가린 쪽만 서버로 올린다.
// - 원본 파일과 가리기 전 그림은 서버에 보내지 않는다(D-T03-1, D-T03-3).
// - Solar 나 OCR 같은 외부 AI 를 부르지 않는다(D-T03-3).
// - 한 쪽이 변환에 실패해도 나머지 쪽은 쓸 수 있다. 실패한 쪽은 표시만 하고 올리지 않는다.
//
// 쓰는 법(교사 화면):
//   import { mountMaterialUpload } from './material-upload.js';
//   const off = mountMaterialUpload(el, { lid, api, onDone: ({ assetId, pages }) => ... });
//   api = { createAsset(lid, {name, pages, kind}) → {assetId}, uploadPage(lid, assetId, n, blob, thumb:boolean), finishAsset(lid, assetId) }
//   (public/api.js 의 같은 이름 함수. 통합 담당이 만든다. 없으면 오류로 알린다.)
//
// 화면 클래스(mu-*)의 모양은 public/style.css 가 맡는다(작업 줄 G). 크기를 여기서 직접 정하지 않는다.

export const LONG_SIDE = 2000;
export const THUMB_SIDE = 320;
export const PAGE_MAX_BYTES = 1024 * 1024;
export const THUMB_MAX_BYTES = 64 * 1024;
export const QUALITIES = [0.85, 0.75, 0.65, 0.55, 0.45, 0.35, 0.28];
export const MAX_PAGES = 200;
const ACCEPT = '.pdf,.hwp,.hwpx,.pptx,.png,.jpg,.jpeg,.webp,.gif,.bmp,.avif,.heic,.heif';

// ---------------- 순수 함수(Node 시험 대상) ----------------

/** 긴 변을 longSide 이하로 줄인 크기. 키우지 않는다. 반올림 뒤에도 한도를 넘지 않게 자른다. */
export function fitSize(w, h, longSide = LONG_SIDE) {
    w = Math.max(1, Math.round(Number(w) || 1)); h = Math.max(1, Math.round(Number(h) || 1));
    const s = Math.min(1, longSide / Math.max(w, h));
    return { w: Math.max(1, Math.min(longSide, Math.round(w * s))), h: Math.max(1, Math.min(longSide, Math.round(h * s))) };
}

/**
 * 품질을 차례로 낮추며 maxBytes 안에 드는 첫 결과를 고른다.
 * encode(q) 는 { size, ... } 를 돌려주는 함수(브라우저에서는 canvas.toBlob). 끝내 넘으면 null 과 마지막 크기.
 */
export async function encodeFitting(encode, maxBytes, qualities = QUALITIES) {
    let last = null;
    for (const q of qualities) {
        const r = await encode(q);
        if (!r) continue;
        last = r;
        if (r.size <= maxBytes) return { ok: true, result: r, quality: q };
    }
    return { ok: false, result: null, lastSize: last ? last.size : 0 };
}

/**
 * 변환 결과와 교사가 뺀 쪽으로 실제로 올릴 쪽 목록을 만든다. 실패한 쪽은 저절로 빠진다.
 * 올릴 쪽은 1부터 다시 번호를 매긴다(서버 쪽 번호 n). src 는 원래 문서의 쪽 번호.
 */
export function buildPageList(pages, excluded = new Set()) {
    const out = [];
    pages.forEach((p, i) => {
        const src = i + 1;
        if (!p || p.failed || excluded.has(src)) return;
        out.push({ n: out.length + 1, src });
    });
    return out;
}

/** 가리기 사각형을 그림 안으로 자르고 너무 작은 것(8px 미만)은 버린다. 좌표는 그림 픽셀. */
export function normalizeRects(rects, w, h, min = 8) {
    const out = [];
    for (const r of rects || []) {
        let x1 = Math.min(r.x, r.x + r.w), y1 = Math.min(r.y, r.y + r.h);
        let x2 = Math.max(r.x, r.x + r.w), y2 = Math.max(r.y, r.y + r.h);
        x1 = Math.max(0, Math.min(w, x1)); x2 = Math.max(0, Math.min(w, x2));
        y1 = Math.max(0, Math.min(h, y1)); y2 = Math.max(0, Math.min(h, y2));
        if (x2 - x1 >= min && y2 - y1 >= min) out.push({ x: Math.round(x1), y: Math.round(y1), w: Math.round(x2 - x1), h: Math.round(y2 - y1) });
    }
    return out;
}

/** 원본 확장자에서 서버 kind(pdf, image, pptx, hwp, hwpx). 모르면 ''. */
export function kindOf(name) {
    const ext = String(name || '').toLowerCase().split('.').pop();
    if (ext === 'pdf') return 'pdf';
    if (ext === 'pptx') return 'pptx';
    if (ext === 'hwp') return 'hwp';
    if (ext === 'hwpx') return 'hwpx';
    if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'heic', 'heif'].includes(ext)) return 'image';
    return '';
}

/** 다시 시도(물러남 0.5초, 1초, 2초). 4xx(429 빼고)는 다시 해도 같으므로 바로 던진다. */
export async function withRetry(fn, { tries = 4, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
    let err;
    for (let i = 0; i < tries; i++) {
        try { return await fn(); } catch (e) {
            err = e;
            const st = Number(e && e.status);
            if (st && st >= 400 && st < 500 && st !== 429) throw e;
            if (i < tries - 1) await wait(500 * 2 ** i);
        }
    }
    throw err;
}

// ---------------- 브라우저 부분 ----------------

function h(tag, attrs = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') e.className = v;
        else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
        else e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c != null) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return e;
}

const toBlob = (canvas, q) => new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', q));

/** 캔버스를 1 MiB 안의 WebP 로. 못 넣으면 null. */
async function encodePage(canvas) {
    const r = await encodeFitting(async (q) => {
        const b = await toBlob(canvas, q);
        if (b && b.type !== 'image/webp') throw Object.assign(new Error('이 브라우저는 WebP 로 저장하지 못합니다.'), { code: 'WEBP_UNSUPPORTED' });
        return b;
    }, PAGE_MAX_BYTES);
    return r.ok ? r.result : null;
}
async function encodeThumb(canvas) {
    const { w, h: hh } = fitSize(canvas.width, canvas.height, THUMB_SIDE);
    const t = document.createElement('canvas'); t.width = w; t.height = hh;
    const g = t.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(canvas, 0, 0, w, hh);
    const r = await encodeFitting((q) => toBlob(t, q), THUMB_MAX_BYTES);
    t.width = 0; t.height = 0;
    return r.ok ? r.result : null;
}

/**
 * 가린 사각형을 그림에 완전히 칠한 뒤(불투명) 다시 WebP 와 미리보기로 만든다.
 * 가리기 전 그림은 돌려주지 않는다. 결과는 { blob, thumb } 또는 1 MiB 를 못 맞추면 null.
 */
export async function reencodeMasked(blob, rects) {
    const bmp = await createImageBitmap(blob);
    try {
        const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
        const g = c.getContext('2d');
        g.drawImage(bmp, 0, 0);
        g.fillStyle = '#000';
        g.globalAlpha = 1;
        for (const r of normalizeRects(rects, c.width, c.height)) g.fillRect(r.x, r.y, r.w, r.h);
        const page = await encodePage(c);
        const thumb = page ? await encodeThumb(c) : null;
        c.width = 0; c.height = 0;
        return page && thumb ? { blob: page, thumb } : null;
    } finally { bmp.close(); }
}

/** 가리기 편집 창. 사각형을 끌어 그리고 저장하면 resolve(rects), 닫으면 resolve(null). */
function openMaskEditor(blob, startRects = []) {
    return new Promise(async (resolve) => {
        const bmp = await createImageBitmap(blob);
        const W = bmp.width, H = bmp.height;
        const canvas = h('canvas', { class: 'mu-mask-canvas', width: W, height: H, 'aria-label': '가릴 곳을 끌어서 사각형으로 표시하세요' });
        let rects = startRects.slice(), drag = null;
        const draw = () => {
            const g = canvas.getContext('2d');
            g.drawImage(bmp, 0, 0);
            g.fillStyle = '#000';
            for (const r of normalizeRects(rects, W, H)) g.fillRect(r.x, r.y, r.w, r.h);
            if (drag) { g.strokeStyle = '#0066cc'; g.lineWidth = Math.max(2, W / 400); g.strokeRect(drag.x, drag.y, drag.w, drag.h); }
        };
        const pt = (ev) => {
            const b = canvas.getBoundingClientRect();
            return { x: (ev.clientX - b.left) * W / b.width, y: (ev.clientY - b.top) * H / b.height };
        };
        canvas.addEventListener('pointerdown', (ev) => { canvas.setPointerCapture(ev.pointerId); const p = pt(ev); drag = { x: p.x, y: p.y, w: 0, h: 0 }; });
        canvas.addEventListener('pointermove', (ev) => { if (!drag) return; const p = pt(ev); drag.w = p.x - drag.x; drag.h = p.y - drag.y; draw(); });
        const end = () => { if (!drag) return; rects.push(drag); drag = null; rects = normalizeRects(rects, W, H); draw(); };
        canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', () => { drag = null; draw(); });
        const close = (val) => { bmp.close(); dlg.close(); dlg.remove(); resolve(val); };
        const dlg = h('dialog', { class: 'mu-mask', 'aria-labelledby': 'mu-mask-title' },
            h('h2', { id: 'mu-mask-title' }, '가리기'),
            h('p', { class: 'mu-hint' }, '학생 이름, 얼굴, 연락처가 보이면 끌어서 검게 가리세요. 가린 그림만 올라가고, 가리기 전 그림은 올라가지 않습니다.'),
            h('div', { class: 'mu-mask-wrap' }, canvas),
            h('div', { class: 'row' },
                h('button', { type: 'button', class: 'btn', onclick: () => { rects.pop(); draw(); } }, '하나 되돌리기'),
                h('button', { type: 'button', class: 'btn', onclick: () => { rects = []; draw(); } }, '모두 지우기'),
                h('span', { class: 'spacer' }),
                h('button', { type: 'button', class: 'btn', onclick: () => close(null) }, '닫기'),
                h('button', { type: 'button', class: 'btn primary', onclick: () => close(normalizeRects(rects, W, H)) }, '가리기 저장')));
        dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(null); });
        document.body.append(dlg);
        draw();
        dlg.showModal();
    });
}

/**
 * 자료 올리기 화면을 el 에 붙인다. 돌려받은 함수로 떼어 낸다(변환 중이면 취소).
 * @param {HTMLElement} el
 * @param {{lid:string, api:{createAsset:Function, uploadPage:Function, finishAsset:Function}, onDone?:Function}} opts
 */
export function mountMaterialUpload(el, { lid, api, onDone } = {}) {
    let ac = null, state = null, busy = false, gone = false;
    const queue = [];   // 여러 파일을 고르면 한 문서씩 확인하고 올린다
    let note = '';      // 앞 파일에서 생긴 문제(다음 파일 안내에 덮이지 않게)
    const urls = new Set();
    const url = (b) => { const u = URL.createObjectURL(b); urls.add(u); return u; };
    const freeUrls = () => { for (const u of urls) URL.revokeObjectURL(u); urls.clear(); };

    const input = h('input', { type: 'file', multiple: true, accept: ACCEPT, class: 'mu-file', id: `mu-file-${lid}` });
    const status = h('p', { class: 'mu-status', role: 'status', 'aria-live': 'polite' }, '');
    const bar = h('progress', { class: 'mu-progress', max: 1, value: 0, hidden: true });
    const grid = h('ol', { class: 'mu-grid', 'aria-label': '쪽 미리보기' });
    const confirmBox = h('input', { type: 'checkbox', id: `mu-ok-${lid}` });
    const uploadBtn = h('button', { type: 'button', class: 'btn primary big', disabled: true, onclick: () => upload() }, '수업에 올리기');
    const skipBtn = h('button', { type: 'button', class: 'btn', onclick: () => { if (busy) return; clearState(); say('이 문서는 올리지 않았어요.'); pump(); } }, '이 문서 빼기');
    const cancelBtn = h('button', { type: 'button', class: 'btn', hidden: true, onclick: () => ac && ac.abort() }, '변환 멈추기');
    const footer = h('div', { class: 'mu-footer', hidden: true },
        h('label', { class: 'check', for: `mu-ok-${lid}` }, confirmBox, ' 학생 이름, 얼굴, 연락처가 보이는 쪽은 빼거나 가렸어요'),
        uploadBtn, skipBtn);
    confirmBox.addEventListener('change', () => refreshButton());

    const drop = h('label', { class: 'mu-drop', for: `mu-file-${lid}` },
        h('strong', {}, '수업 자료를 고르거나 여기로 끌어 놓으세요(여러 개도 돼요)'),
        h('span', { class: 'mu-hint' }, 'PDF, 한/글(HWP, HWPX), PPTX, 그림. 50MB 미만, 200쪽까지. 파일은 이 기기에서만 그림으로 바뀌고 원본은 서버로 가지 않아요.'));
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); enqueue(e.dataTransfer?.files); });
    input.addEventListener('change', () => { enqueue(input.files); input.value = ''; });

    el.replaceChildren(h('section', { class: 'mu', 'aria-label': '수업 자료 올리기' }, drop, input, h('div', { class: 'row' }, bar, cancelBtn), status, grid, footer));

    function say(msg) { status.textContent = [note, msg, queue.length ? `남은 문서 ${queue.length}개.` : ''].filter(Boolean).join(' '); }
    function clearState() { state = null; freeUrls(); grid.replaceChildren(); footer.hidden = true; confirmBox.checked = false; refreshButton(); }
    function enqueue(files) {
        queue.push(...(files || []));
        if (busy || state) say(state && !busy ? '지금 문서를 먼저 올리거나 빼 주세요.' : '차례로 바꿔 드릴게요.');
        pump();
    }
    function pump() { if (!gone && !busy && !state && queue.length) start(queue.shift()); }
    function refreshButton() {
        const list = state ? buildPageList(state.pages, state.excluded) : [];
        uploadBtn.disabled = busy || !list.length || !confirmBox.checked;
        uploadBtn.textContent = list.length ? `수업에 올리기(${list.length}쪽)` : '수업에 올리기';
    }

    async function start(file) {
        if (busy) return;
        const kind = kindOf(file.name);
        if (!kind) { note = `${file.name}: 지원하지 않는 파일이에요(PDF, 한/글, PPTX, 그림만).`; say(''); pump(); return; }
        busy = true; freeUrls(); grid.replaceChildren(); footer.hidden = true; confirmBox.checked = false;
        ac = new AbortController(); cancelBtn.hidden = false; bar.hidden = false; bar.value = 0;
        say(`${file.name} 을(를) 그림으로 바꾸는 중이에요.`);
        try {
            const { convert } = await import('./convert/index.js');
            const r = await convert(file, { signal: ac.signal, onProgress: (p) => { bar.value = p.ratio || 0; if (p.message) say(p.message); } });
            if (gone) return;
            state = { name: file.name, kind, pages: r.pages, thumbs: r.thumbs, excluded: new Set(), masks: new Map() };
            const bad = r.pages.filter((p) => p.failed).length;
            say(`${r.pages.length}쪽을 만들었어요.${bad ? ` ${bad}쪽은 바꾸지 못해 빠집니다.` : ''} 쪽을 확인하고 필요하면 빼거나 가리세요.${r.warnings.length ? ' ' + r.warnings.join(' ') : ''}`);
            note = '';
            renderGrid();
            footer.hidden = false;
        } catch (e) {
            if (gone) return;
            state = null;
            note = `${file.name}: ${e && e.message ? e.message : '바꾸지 못했어요.'}`; say('');
        } finally {
            busy = false; cancelBtn.hidden = true; bar.hidden = true; ac = null; refreshButton();
        }
        pump();   // 실패했으면 다음 파일로(성공이면 state 가 있어 기다린다)
    }

    function renderGrid() {
        grid.replaceChildren(...state.pages.map((p, i) => {
            const src = i + 1;
            if (p.failed) {
                return h('li', { class: 'mu-page failed' },
                    h('div', { class: 'mu-thumb mu-thumb-failed', 'aria-hidden': 'true' }, '✕'),
                    h('div', { class: 'mu-cap' }, `${src}쪽`, h('span', { class: 'mu-err' }, `바꾸지 못함: ${p.message}`)));
            }
            const out = state.excluded.has(src);
            const masked = state.masks.has(src);
            const img = h('img', { class: 'mu-thumb', src: url(state.thumbs[i]), alt: `${src}쪽 미리보기` });
            return h('li', { class: 'mu-page' + (out ? ' excluded' : '') },
                img,
                h('div', { class: 'mu-cap' }, `${src}쪽`, masked ? h('span', { class: 'mu-tag' }, '가림') : null, out ? h('span', { class: 'mu-tag' }, '뺌') : null),
                h('div', { class: 'row' },
                    h('button', { type: 'button', class: 'btn', 'aria-pressed': out ? 'true' : 'false', onclick: () => { out ? state.excluded.delete(src) : state.excluded.add(src); renderGrid(); refreshButton(); } }, out ? '다시 넣기' : '빼기'),
                    h('button', { type: 'button', class: 'btn', disabled: out, onclick: () => mask(i) }, '가리기')));
        }));
        refreshButton();
    }

    async function mask(i) {
        const src = i + 1;
        const prev = state.masks.get(src);
        const rects = await openMaskEditor(prev ? prev.orig : state.pages[i].blob, prev ? prev.rects : []);
        if (!rects || gone) return;
        const orig = prev ? prev.orig : state.pages[i].blob;   // 가리기 전 그림은 기기 메모리에만(다시 가리기용), 서버로 안 보냄
        if (!rects.length) {
            if (prev) { state.pages[i] = { ...state.pages[i], blob: orig }; state.thumbs[i] = prev.origThumb; state.masks.delete(src); }
            renderGrid(); return;
        }
        say(`${src}쪽을 가리는 중이에요.`);
        const r = await reencodeMasked(orig, rects);
        if (!r) { say(`${src}쪽을 가린 뒤 1MB 안으로 줄이지 못했어요. 이 쪽을 빼 주세요.`); return; }
        state.masks.set(src, { rects, orig, origThumb: prev ? prev.origThumb : state.thumbs[i] });
        state.pages[i] = { ...state.pages[i], blob: r.blob };
        state.thumbs[i] = r.thumb;
        say(`${src}쪽을 가렸어요.`);
        renderGrid();
    }

    async function upload() {
        if (busy || !state) return;
        if (!api || typeof api.createAsset !== 'function' || typeof api.uploadPage !== 'function' || typeof api.finishAsset !== 'function') { say('올리기 연결이 아직 준비되지 않았어요.'); return; }
        const list = buildPageList(state.pages, state.excluded);
        if (!list.length) return;
        if (list.length > MAX_PAGES) { say(`${MAX_PAGES}쪽까지만 올릴 수 있어요.`); return; }
        busy = true; refreshButton(); bar.hidden = false; bar.value = 0;
        try {
            const { assetId } = await withRetry(() => api.createAsset(lid, { name: state.name.slice(0, 80), pages: list.length, kind: state.kind }));
            for (let k = 0; k < list.length; k++) {
                if (gone) return;
                const { n, src } = list[k];
                say(`올리는 중: ${k + 1}/${list.length}쪽`);
                await withRetry(() => api.uploadPage(lid, assetId, n, state.pages[src - 1].blob, false));
                await withRetry(() => api.uploadPage(lid, assetId, n, state.thumbs[src - 1], true));
                bar.value = (k + 1) / list.length;
            }
            await withRetry(() => api.finishAsset(lid, assetId));
            say(`${list.length}쪽을 수업에 올렸어요.`);
            const done = { assetId, pages: list.length, name: state.name };
            clearState();
            if (typeof onDone === 'function') await onDone({ ...done, left: queue.length });
        } catch (e) {
            say(`올리지 못했어요. ${e && e.message ? e.message : ''} 다시 눌러 주세요.`);
        } finally {
            busy = false; bar.hidden = true; refreshButton();
        }
        pump();
    }

    return () => { gone = true; if (ac) ac.abort(); freeUrls(); el.replaceChildren(); };
}
