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

export function remainingPageCount(total, uploaded) {
    return Math.max(0, (Number(total) || 0) - (Number(uploaded) || 0));
}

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

/**
 * 쪽 크게 보기 창: 한 쪽씩 크게 넘겨 보며 끌어서 가리거나 뺀다. 보이는 그대로 남으므로 저장 단추가 따로 없다.
 *   st: 올리기 상태, start: 처음 볼 자리(0부터), onMask(i, rects), onToggle(i) 는 바뀔 때 부른다. 돌려준 함수로 닫는다.
 */
function openViewer(st, start, { onMask, onToggle, onClose }) {
    const order = st.pages.map((p, i) => (p.failed ? -1 : i)).filter((i) => i >= 0);
    let i = start, bmp = null, rects = [], dirty = false, drag = null, turn = 0, closed = false;
    const canvas = h('canvas', { class: 'mu-mask-canvas', 'aria-label': '가릴 곳을 끌어서 덮으세요' });
    const title = h('h2', { id: 'mu-mask-title', tabindex: '-1' });
    const undo = h('button', { type: 'button', class: 'btn-plain', onclick: () => { rects.pop(); dirty = true; draw(); } }, '되돌리기');
    const out = h('button', { type: 'button', class: 'btn-plain', onclick: () => { onToggle(i); draw(); } });
    const prev = h('button', { type: 'button', class: 'btn-plain', onclick: () => go(-1) }, '◀ 이전 쪽');
    const next = h('button', { type: 'button', class: 'btn-plain', onclick: () => go(1) }, '다음 쪽 ▶');
    const near = (d) => order[order.indexOf(i) + d];
    function draw() {
        const W = canvas.width, H = canvas.height, gone = st.excluded.has(i + 1);
        title.textContent = `${i + 1}쪽${gone ? ' (뺀 쪽)' : ''}`;
        out.textContent = gone ? '다시 넣기' : '이 쪽 빼기';
        undo.disabled = !rects.length;
        prev.disabled = near(-1) === undefined; next.disabled = near(1) === undefined;
        if (!bmp) return;
        const g = canvas.getContext('2d');
        g.drawImage(bmp, 0, 0);
        g.fillStyle = '#000';
        for (const r of normalizeRects(rects, W, H)) g.fillRect(r.x, r.y, r.w, r.h);
        if (drag) { g.strokeStyle = '#0066cc'; g.lineWidth = Math.max(2, W / 400); g.strokeRect(drag.x, drag.y, drag.w, drag.h); }
    }
    async function load(k) {
        const my = ++turn, m = st.masks.get(k + 1);
        bmp?.close(); bmp = null;
        i = k; rects = m ? m.rects.slice() : []; dirty = false; drag = null;
        const b = await createImageBitmap(m ? m.orig : st.pages[k].blob);
        if (closed || my !== turn) { b.close(); return; }
        bmp = b; canvas.width = b.width; canvas.height = b.height;
        draw();
    }
    function keep() { if (dirty) { dirty = false; onMask(i, normalizeRects(rects, canvas.width, canvas.height)); } }
    function go(d) { const k = near(d); if (k === undefined) return; keep(); load(k).catch(close); }
    function close() { if (closed) return; keep(); closed = true; bmp?.close(); dlg.close(); dlg.remove(); onClose(i); }
    const pt = (ev) => {
        const b = canvas.getBoundingClientRect();
        return { x: (ev.clientX - b.left) * canvas.width / b.width, y: (ev.clientY - b.top) * canvas.height / b.height };
    };
    canvas.addEventListener('pointerdown', (ev) => { if (!bmp) return; canvas.setPointerCapture(ev.pointerId); const p = pt(ev); drag = { x: p.x, y: p.y, w: 0, h: 0 }; });
    canvas.addEventListener('pointermove', (ev) => { if (!drag) return; const p = pt(ev); drag.w = p.x - drag.x; drag.h = p.y - drag.y; draw(); });
    canvas.addEventListener('pointerup', () => {
        if (!drag) return;
        const n = rects.length;
        rects = normalizeRects([...rects, drag], canvas.width, canvas.height); drag = null;
        if (rects.length > n) dirty = true;
        draw();
    });
    canvas.addEventListener('pointercancel', () => { drag = null; draw(); });
    const dlg = h('dialog', { class: 'mu-mask', 'aria-labelledby': 'mu-mask-title' },
        h('div', { class: 'mu-mask-head' }, title, h('p', { class: 'mu-hint' }, '이름, 얼굴, 연락처를 끌어서 덮으세요. 덮은 그림만 올라가요.')),
        h('div', { class: 'mu-mask-wrap' }, canvas),
        h('div', { class: 'row' }, prev, next, h('span', { class: 'spacer' }), undo, out,
            h('button', { type: 'button', class: 'btn-primary', onclick: close }, '다 봤어요')));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });   // Esc 로 닫아도 가린 것은 남는다
    document.body.append(dlg);
    dlg.showModal(); title.focus();
    load(start).catch(close);
    return close;
}

const STEPS = ['파일 고르기', '쪽 확인', '올리기'];

/**
 * 자료 올리기 화면을 el 에 붙인다. 돌려받은 함수로 떼어 낸다(변환 중이면 취소).
 * 파일 고르기, 쪽 확인, 올리기 차례로 그때 할 일만 보인다.
 * @param {HTMLElement} el
 * @param {{lid:string, api:{createAsset:Function, uploadPage:Function, finishAsset:Function}, onDone?:Function}} opts
 */
export function mountMaterialUpload(el, { lid, api, onDone } = {}) {
    let ac = null, state = null, busy = false, gone = false, closeViewer = null;
    const queue = [];   // 여러 파일을 고르면 한 문서씩 확인하고 올린다
    let note = '';      // 앞 파일에서 생긴 문제(다음 파일 안내에 덮이지 않게)
    const urls = new Map();
    const url = (b) => { if (!urls.has(b)) urls.set(b, URL.createObjectURL(b)); return urls.get(b); };
    const freeUrls = () => { for (const u of urls.values()) URL.revokeObjectURL(u); urls.clear(); };

    const steps = STEPS.map((t, i) => h('li', {}, h('span', { class: 'mu-no', 'aria-hidden': 'true' }, String(i + 1)), t));
    const input = h('input', { type: 'file', multiple: true, accept: ACCEPT, class: 'mu-file', id: `mu-file-${lid}` });
    const status = h('p', { class: 'mu-status', role: 'status', 'aria-live': 'polite' }, '');
    const bar = h('progress', { class: 'mu-progress', max: 1, value: 0, 'aria-label': '진행', hidden: true });
    const grid = h('ol', { class: 'mu-grid', 'aria-label': '쪽 미리보기' });
    const confirmBox = h('input', { type: 'checkbox', id: `mu-ok-${lid}` });
    const uploadBtn = h('button', { type: 'button', class: 'btn-primary', disabled: true, onclick: () => upload() }, '수업에 올리기');
    const skipBtn = h('button', { type: 'button', class: 'btn-plain', onclick: () => { if (busy) return; clearState(); say('이 문서는 올리지 않았어요.'); pump(); } }, '올리지 않기');
    const cancelBtn = h('button', { type: 'button', class: 'btn-plain', hidden: true, onclick: () => ac && ac.abort() }, '멈추기');
    const footer = h('div', { class: 'mu-footer', hidden: true },
        h('label', { class: 'check', for: `mu-ok-${lid}` }, confirmBox, h('span', {}, '학생 이름, 얼굴, 연락처가 보이는 쪽은 빼거나 가렸어요')),
        uploadBtn, skipBtn);
    confirmBox.addEventListener('change', () => refreshButton());

    const drop = h('label', { class: 'mu-drop', for: `mu-file-${lid}` },
        h('span', { class: 'btn btn-primary' }, '파일 고르기'),
        h('span', { class: 'mu-hint' }, '여기로 끌어 놓아도 돼요. PDF, 한/글, PPTX, 그림을 200쪽까지 올려요.'),
        h('span', { class: 'mu-hint' }, '이 기기에서 그림으로 바꿔 올리고, 원본 파일은 보내지 않아요.'));
    input.addEventListener('change', () => { enqueue(input.files); input.value = ''; });

    const root = h('section', { class: 'mu', 'aria-label': '수업 자료 올리기' }, h('ol', { class: 'mu-steps', 'aria-label': '올리는 순서' }, steps),
        drop, input, status, h('div', { class: 'row mu-run' }, bar, cancelBtn), grid, footer);
    // 확인하는 중에 끌어다 놓아도 브라우저가 파일을 열어 버리지 않게 화면 전체가 받는다
    root.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    root.addEventListener('dragleave', (e) => { if (!root.contains(e.relatedTarget)) drop.classList.remove('over'); });
    root.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); enqueue(e.dataTransfer?.files); });
    el.replaceChildren(root);
    setStep(1);

    // 지금 단계만 보인다: 1 고르기(working 이면 바꾸는 중), 2 확인, 3 올리는 중
    function setStep(n, working = false) {
        root.dataset.step = String(n);
        steps.forEach((li, i) => {
            if (i + 1 === n) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
            li.firstChild.textContent = i + 1 < n ? '✓' : String(i + 1);
        });
        drop.hidden = n !== 1 || working;
        bar.hidden = !working; cancelBtn.hidden = !(n === 1 && working);
        if (working) bar.value = 0;
        grid.hidden = footer.hidden = n !== 2;
    }
    function say(msg) { status.textContent = [note, msg, queue.length ? `남은 문서 ${queue.length}개.` : ''].filter(Boolean).join(' '); }
    function clearState() { state = null; freeUrls(); grid.replaceChildren(); confirmBox.checked = false; setStep(1); refreshButton(); }
    function enqueue(files) {
        queue.push(...(files || []));
        if (busy || state) say(state && !busy ? '지금 문서를 먼저 올려 주세요.' : '차례로 바꿔 드릴게요.');
        pump();
    }
    function pump() { if (!gone && !busy && !state && queue.length) start(queue.shift()); }
    function refreshButton() {
        const list = state ? buildPageList(state.pages, state.excluded) : [];
        uploadBtn.disabled = busy || !list.length || !confirmBox.checked || !!state?.masking;   // 가린 그림을 만드는 동안에는 올리지 않는다
        uploadBtn.textContent = list.length ? `수업에 올리기(${list.length}쪽)` : '수업에 올리기';
    }

    async function start(file) {
        if (busy) return;
        const kind = kindOf(file.name);
        if (!kind) { note = `${file.name}: 올릴 수 없는 파일이에요. PDF, 한/글, PPTX, 그림을 골라 주세요.`; say(''); pump(); return; }
        busy = true; freeUrls(); grid.replaceChildren(); confirmBox.checked = false;
        ac = new AbortController(); setStep(1, true);
        say(`「${file.name}」 파일을 그림으로 바꾸는 중이에요.`);
        let ready = false;
        try {
            const { convert } = await import('./convert/index.js');
            const r = await convert(file, { signal: ac.signal, onProgress: (p) => { bar.value = p.ratio || 0; if (p.message) say(p.message); } });
            if (gone) return;
            state = { name: file.name, kind, pages: r.pages, thumbs: r.thumbs, excluded: new Set(), masks: new Map(), masking: 0 };
            const bad = r.pages.filter((p) => p.failed).length;
            say(['쪽을 눌러 크게 보고, 학생 이름이나 얼굴이 있으면 가리거나 빼 주세요.', bad ? `${bad}쪽은 바꾸지 못해 빠져요.` : '', ...r.warnings].filter(Boolean).join(' '));
            note = '';
            grid.replaceChildren(...state.pages.map((p, i) => pageItem(i)));
            ready = true;
        } catch (e) {
            if (gone) return;
            state = null;
            note = `${file.name}: ${e && e.message ? e.message : '바꾸지 못했어요.'}`; say('');
        } finally {
            busy = false; ac = null; setStep(ready ? 2 : 1); refreshButton();
        }
        pump();   // 실패했으면 다음 파일로(성공이면 state 가 있어 기다린다)
    }

    // 쪽 하나: 그림을 누르면 크게 보며 가리고, 모서리 글로 바로 뺀다
    function pageItem(i) {
        const src = i + 1, p = state.pages[i];
        if (p.failed) {
            return h('li', { class: 'mu-page failed' },
                h('div', { class: 'mu-thumb mu-thumb-failed', 'aria-hidden': 'true' }, '✕'),
                h('div', { class: 'mu-cap' }, `${src}쪽`, h('span', { class: 'mu-err' }, `빠져요: ${p.message}`)));
        }
        const out = state.excluded.has(src), masked = state.masks.has(src);
        return h('li', { class: 'mu-page' + (out ? ' excluded' : '') },
            h('button', { type: 'button', class: 'mu-open', 'aria-label': `${src}쪽 크게 보고 가리기${masked ? ', 가림' : ''}${out ? ', 뺌' : ''}`, onclick: () => look(i) },
                h('img', { class: 'mu-thumb', src: url(state.thumbs[i]), alt: '' }),
                h('span', { class: 'mu-cap' }, `${src}쪽`, masked ? h('span', { class: 'mu-tag' }, '가림') : null)),
            h('button', { type: 'button', class: 'mu-out', 'aria-label': `${src}쪽 ${out ? '다시 넣기' : '빼기'}`, onclick: () => { toggle(i); grid.children[i].querySelector('.mu-out')?.focus(); } }, out ? '다시 넣기' : '빼기'));
    }
    function redraw(i) { grid.children[i]?.replaceWith(pageItem(i)); refreshButton(); }
    function toggle(i) { const src = i + 1; if (!state.excluded.delete(src)) state.excluded.add(src); redraw(i); }
    function look(i) {
        if (busy || !state) return;
        closeViewer = openViewer(state, i, { onMask: mask, onToggle: toggle, onClose: (k) => { closeViewer = null; grid.children[k]?.querySelector('.mu-open')?.focus(); } });
    }

    async function mask(i, rects) {
        const st = state, src = i + 1, prev = st.masks.get(src);
        const orig = prev ? prev.orig : st.pages[i].blob;   // 가리기 전 그림은 기기 메모리에만(다시 가리기용), 서버로 안 보냄
        const origThumb = prev ? prev.origThumb : st.thumbs[i];
        if (!rects.length) {
            if (prev) { st.pages[i] = { ...st.pages[i], blob: orig }; st.thumbs[i] = origThumb; st.masks.delete(src); }
            redraw(i); return;
        }
        const m = { rects, orig, origThumb };
        st.masks.set(src, m); st.masking++; refreshButton();
        let r = null;
        try { r = await reencodeMasked(orig, rects); } catch { /* 아래에서 쪽을 뺀다 */ }
        st.masking--;
        if (st.masks.get(src) === m) {   // 그사이 다시 가렸으면 새 것이 이긴다
            if (r) { st.pages[i] = { ...st.pages[i], blob: r.blob }; st.thumbs[i] = r.thumb; }
            else st.pages[i] = { failed: true, message: '가린 그림을 만들지 못했어요' };   // 가리지 못한 그림이 올라가지 않게 아예 뺀다
        }
        if (!gone && state === st) redraw(i);
    }

    async function upload() {
        if (busy || !state || state.masking) return;
        if (!api || typeof api.createAsset !== 'function' || typeof api.uploadPage !== 'function' || typeof api.finishAsset !== 'function') { say('올리기 연결이 아직 준비되지 않았어요.'); return; }
        const list = buildPageList(state.pages, state.excluded);
        if (!list.length) return;
        if (list.length > MAX_PAGES) { say(`${MAX_PAGES}쪽까지만 올릴 수 있어요. 쪽을 빼 주세요.`); return; }
        busy = true; refreshButton(); setStep(3, true);
        let assetId = '', pendingAbortId = state.abortAssetId || '', uploaded = 0, ready = false;
        try {
            if (pendingAbortId) {
                await api.abortAsset(lid, pendingAbortId);
                state.abortAssetId = '';
                pendingAbortId = '';
            }
            ({ assetId } = await withRetry(() => api.createAsset(lid, { name: state.name.slice(0, 80), pages: list.length, kind: state.kind })));
            state.abortAssetId = assetId;
            for (let k = 0; k < list.length; k++) {
                if (gone) return;
                const { n, src } = list[k];
                say(`올리는 중이에요. ${k + 1}/${list.length}쪽`);
                await withRetry(() => api.uploadPage(lid, assetId, n, state.pages[src - 1].blob, false));
                await withRetry(() => api.uploadPage(lid, assetId, n, state.thumbs[src - 1], true));
                uploaded++;
                bar.value = (k + 1) / list.length;
            }
            await withRetry(() => api.finishAsset(lid, assetId));
            ready = true;
            state.abortAssetId = '';
            say(`${list.length}쪽을 수업에 올렸어요.`);
            const done = { assetId, pages: list.length, name: state.name };
            clearState();
            if (typeof onDone === 'function') await onDone({ ...done, left: queue.length });
        } catch (e) {
            const remaining = remainingPageCount(list.length, uploaded);
            let cleanup = '';
            const abortId = assetId || pendingAbortId;
            if (abortId && !ready && typeof api.abortAsset === 'function') {
                try {
                    const result = await api.abortAsset(lid, abortId);
                    if (state) state.abortAssetId = '';
                    cleanup = result.already ? '쪽 공간 정리가 끝났어요.' : `${result.releasedPages || 0}쪽 공간을 돌려받았어요.`;
                } catch (abortError) {
                    if (state) state.abortAssetId = abortId;
                    cleanup = `공간 정리를 못 했어요. ${errText(abortError)}`;
                }
            } else if (ready) cleanup = '자료는 올라갔지만 수업에 넣지 못했어요. 반 목록에서 확인해 주세요.';
            say(`올리지 못했어요. ${e && e.message ? e.message : ''} 남은 쪽 ${remaining}쪽. ${cleanup} 「수업에 올리기」를 다시 눌러 주세요.`);
        } finally {
            busy = false; setStep(state ? 2 : 1); refreshButton();
        }
        pump();
    }

    return () => { gone = true; if (ac) ac.abort(); closeViewer?.(); freeUrls(); el.replaceChildren(); };
}
