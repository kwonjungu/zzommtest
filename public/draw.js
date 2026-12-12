// 쭘 수업 판서 화면 모듈(설계서 7-1). 쭘 public/zzoom/draw.js 의 생각을 따르되 도형을 더해 새로 짰다.
// 하는 일: 마우스와 손가락으로 펜, 형광펜, 도형 6종 그리기. 도형 미리보기, 모눈 맞춤, Shift 또는 두 손가락 정형,
//          0.35초 묶음 전송, 끊긴 동안 모아 두었다가 이어지면 보내기, 받은 선(구독 결과) 다시 그리기.
// 쓰는 법:
//   const board = createBoard({ canvas, send, page: 1, epoch: 0, aspect: 0.75 });
//   board.setTool({ tool: 'pen'|'hl'|'shape', kind?, color, w, fill?, n? });
//   board.setStrokes(listFromSubscription)   // [{id, page, epoch, tool, ...}]  — 화면 쪽에서 Firestore 구독 결과를 넘김
//   board.setPage(page, epoch); board.setGrid(true|false); board.setLocked(true|false); board.destroy();
//   send(strokes) 는 Promise 를 돌려준다. 실패하면 { retry: true } 형태 오류(네트워크)는 다시 보내고, 그 밖의 오류는 버리고 onError 로 알린다.
import { getStroke } from './vendor/perfect-freehand-1.2.3.mjs';
import { shapePoints, constrain, snap, PALETTE } from './shapes.js';

export const SEND_GAP = 350;       // 묶음 간격(ms)
export const BATCH_MAX = 20;       // 서버 한 번에 20선
const PENDING_MAX = 400;           // 끊긴 동안 모아 둘 선 수 상한(넘으면 오래된 것부터 버림)

export function createBoard({ canvas, send, page = 1, epoch = 0, aspect = 0.75, grid = false, gridStep = 20, onError = () => {}, onLocal = () => {} }) {
    const ctx = canvas.getContext('2d');
    let tool = { tool: 'pen', color: PALETTE.pen[2], w: 0.004 };
    let strokes = [];              // 저장된 선(구독)
    const local = new Map();       // 아직 저장 확인 안 된 내 선 (임시 id → 선)
    let queue = [], timer = null, sending = false, locked = false, destroyed = false;
    let draft = null;              // 그리는 중인 선
    const pointers = new Map();    // 지금 닿은 손가락들(두 손가락 정형)
    let shiftKey = false;

    // ---- 좌표 ----
    const size = () => { const r = canvas.getBoundingClientRect(); return { w: r.width, h: r.width * aspect, left: r.left, top: r.top }; };
    function toUnit(ev) {
        const { w, h, left, top } = size();
        let x = (ev.clientX - left) / w, y = (ev.clientY - top) / h;
        x = Math.min(1, Math.max(0, x)); y = Math.min(1, Math.max(0, y));
        return grid && tool.tool === 'shape' ? snap(x, y, gridStep, aspect) : [x, y];
    }
    function fit() {
        const { w, h } = size(), dpr = Math.min(2, window.devicePixelRatio || 1);
        canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
        canvas.style.height = h + 'px';
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        draw();
    }

    // ---- 그리기 ----
    function drawGrid(w, h) {
        ctx.save(); ctx.strokeStyle = '#e0e0e0'; ctx.lineWidth = 1;
        const gx = w / gridStep;
        for (let x = gx; x < w; x += gx) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
        for (let y = gx; y < h; y += gx) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
        ctx.restore();
    }
    function paint(s, w, h) {
        ctx.save();
        if (s.tool === 'shape') {
            ctx.strokeStyle = s.color; ctx.lineWidth = Math.max(1, s.w * w); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
            const p = shapePoints(s, aspect).map(([x, y]) => [x * w, y * h]);
            ctx.beginPath(); ctx.moveTo(p[0][0], p[0][1]);
            for (let i = 1; i < p.length; i++) ctx.lineTo(p[i][0], p[i][1]);
            if (!['line', 'arrow'].includes(s.kind)) ctx.closePath();
            if (s.fill) { ctx.globalAlpha = 0.2; ctx.fillStyle = s.color; ctx.fill(); ctx.globalAlpha = 1; }
            ctx.stroke();
            if (s.kind === 'arrow') {
                const [[x1, y1], [x2, y2]] = p, a = Math.atan2(y2 - y1, x2 - x1), L = Math.max(10, s.w * w * 4);
                ctx.beginPath(); ctx.moveTo(x2, y2); ctx.lineTo(x2 - L * Math.cos(a - 0.45), y2 - L * Math.sin(a - 0.45));
                ctx.moveTo(x2, y2); ctx.lineTo(x2 - L * Math.cos(a + 0.45), y2 - L * Math.sin(a + 0.45)); ctx.stroke();
            }
        } else {
            const pts = []; for (let i = 0; i < s.pts.length; i += 3) pts.push([s.pts[i] * w, s.pts[i + 1] * h, s.pts[i + 2]]);
            const out = getStroke(pts, { size: Math.max(1.5, s.w * w * (s.tool === 'hl' ? 3 : 1)), thinning: s.tool === 'hl' ? 0 : 0.5, smoothing: 0.5, streamline: 0.4 });
            if (out.length) {
                ctx.globalAlpha = s.tool === 'hl' ? 0.4 : 1; ctx.fillStyle = s.color;
                ctx.beginPath(); ctx.moveTo(out[0][0], out[0][1]); for (const [x, y] of out) ctx.lineTo(x, y); ctx.closePath(); ctx.fill();
            }
        }
        ctx.restore();
    }
    function draw() {
        if (destroyed) return;
        const { w, h } = size();
        ctx.clearRect(0, 0, w, h);
        if (grid) drawGrid(w, h);
        // 형광펜이 아래, 펜과 도형이 위
        const all = [...strokes.filter(s => s.page === page && s.epoch === epoch), ...local.values()].sort((a, b) => (a.tool === 'hl' ? 0 : 1) - (b.tool === 'hl' ? 0 : 1));
        for (const s of all) paint(s, w, h);
        if (draft) paint(draft, w, h);
    }
    let raf = 0; const redraw = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); }); };

    // ---- 입력 ----
    function shapeDraft(x1, y1, x2, y2, twoFinger) {
        if (shiftKey || twoFinger) [x1, y1, x2, y2] = constrain(tool.kind, x1, y1, x2, y2, aspect);
        const c = v => Math.min(1, Math.max(0, v));
        const s = { page, epoch, tool: 'shape', color: tool.color, w: tool.w, kind: tool.kind, x1: c(x1), y1: c(y1), x2: c(x2), y2: c(y2) };
        if (tool.kind === 'poly') s.n = tool.n || 5;
        if (tool.fill && !['line', 'arrow'].includes(tool.kind)) s.fill = true;
        return s;
    }
    function down(ev) {
        if (locked) return;
        pointers.set(ev.pointerId, ev);
        if (pointers.size > 1) { if (draft?.tool !== 'shape') draft = null; return; }   // 두 번째 손가락: 도형이면 정형, 펜이면 취소
        canvas.setPointerCapture?.(ev.pointerId);
        const [x, y] = toUnit(ev);
        draft = tool.tool === 'shape'
            ? { ...shapeDraft(x, y, x, y), _start: [x, y] }
            : { page, epoch, tool: tool.tool, color: tool.color, w: tool.w, pts: [x, y, ev.pressure || 0.5] };
        ev.preventDefault(); redraw();
    }
    function move(ev) {
        if (!draft || locked) return;
        if (pointers.has(ev.pointerId)) pointers.set(ev.pointerId, ev);
        if ([...pointers.keys()][0] !== ev.pointerId) return;   // 첫 손가락만 그린다
        const [x, y] = toUnit(ev);
        if (draft.tool === 'shape') {
            const [sx, sy] = draft._start;
            draft = { ...shapeDraft(sx, sy, x, y, pointers.size > 1), _start: [sx, sy] };
        } else if (draft.pts.length < 4500 - 3) {
            const n = draft.pts.length;
            if (Math.hypot(x - draft.pts[n - 3], y - draft.pts[n - 2]) > 0.0015) draft.pts.push(x, y, ev.pressure || 0.5);
        }
        ev.preventDefault(); redraw();
    }
    function up(ev) {
        const first = [...pointers.keys()][0] === ev.pointerId;
        pointers.delete(ev.pointerId);
        if (!draft || !first) return;
        const s = draft; draft = null; delete s._start;
        const ok = s.tool === 'shape' ? !(s.x1 === s.x2 && s.y1 === s.y2) && Math.hypot(s.x2 - s.x1, s.y2 - s.y1) > 0.005 : s.pts.length >= 6;
        if (ok) {
            if (s.pts) s.pts = s.pts.map(v => Math.round(v * 10000) / 10000);
            const tmp = 'tmp' + Math.random().toString(36).slice(2);
            local.set(tmp, s); onLocal(s); enqueue(tmp, s);
        }
        redraw();
    }
    const key = ev => { shiftKey = ev.shiftKey; };
    canvas.style.touchAction = 'none';
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    window.addEventListener('keydown', key); window.addEventListener('keyup', key);
    const ro = new ResizeObserver(fit); ro.observe(canvas);
    const online = () => flush();
    window.addEventListener('online', online);

    // ---- 보내기: 0.35초 묶음, 끊기면 모아 두기 ----
    function enqueue(tmp, s) {
        queue.push({ tmp, s });
        if (queue.length > PENDING_MAX) { const drop = queue.splice(0, queue.length - PENDING_MAX); for (const d of drop) local.delete(d.tmp); }
        if (!timer) timer = setTimeout(flush, SEND_GAP);
    }
    async function flush() {
        timer = null;
        if (sending || !queue.length || destroyed) return;
        if (navigator.onLine === false) return;   // online 사건에서 다시
        sending = true;
        const batch = queue.slice(0, BATCH_MAX);
        try {
            await send(batch.map(b => b.s));
            queue.splice(0, batch.length);
            // 저장된 선은 구독으로 돌아온다. 잠깐 겹쳐 보여도 되도록 조금 뒤에 임시 선을 지운다.
            setTimeout(() => { for (const b of batch) local.delete(b.tmp); redraw(); }, 1500);
        } catch (e) {
            if (e && e.retry) { /* 끊김: 그대로 두고 다시 */ }
            else { queue.splice(0, batch.length); for (const b of batch) local.delete(b.tmp); onError(e); redraw(); }
        } finally {
            sending = false;
            if (queue.length && !timer) timer = setTimeout(flush, queue.length ? SEND_GAP : 2000);
        }
    }

    fit();
    return {
        setTool(t) { tool = { ...tool, ...t }; },
        setStrokes(list) { strokes = Array.isArray(list) ? list : []; redraw(); },
        setPage(p, e = 0) { page = p; epoch = e; draft = null; redraw(); },
        setGrid(on) { grid = !!on; redraw(); },
        setLocked(on) { locked = !!on; if (locked) draft = null; redraw(); },
        pending: () => queue.length,
        flush,
        destroy() {
            destroyed = true; clearTimeout(timer); ro.disconnect();
            canvas.removeEventListener('pointerdown', down); canvas.removeEventListener('pointermove', move);
            canvas.removeEventListener('pointerup', up); canvas.removeEventListener('pointercancel', up);
            window.removeEventListener('keydown', key); window.removeEventListener('keyup', key); window.removeEventListener('online', online);
        }
    };
}

// 서버로 보내는 send 를 만드는 도우미(api 는 줄 F 의 public/api.js). 네트워크 실패와 5xx 는 retry 로 표시한다.
export function makeSender(postJson, lid, { mine = false } = {}) {
    return async list => {
        let r;
        try { r = await postJson(`/api/lessons/${lid}/strokes`, { strokes: list, mine }); }
        catch (e) { throw Object.assign(e || new Error('network'), { retry: true }); }
        return r;
    };
}
