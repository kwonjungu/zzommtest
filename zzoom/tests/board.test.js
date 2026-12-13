'use strict';
// 판서 보내기 대기열(D-T01-3): 획을 그린 순간의 공개 범위, 쪽, 세대가 전송 끝까지 고정되는지. DOM 없이 draw.js 의 순수 부분만 시험한다.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const load = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'draw.js')).href);

// 손으로 돌리는 시계: schedule 은 할 일만 모아 두고 run() 으로 실행
function manualClock() {
    const jobs = [];
    return { schedule: fn => { jobs.push(fn); return jobs.length; }, cancel: () => {}, async run() { while (jobs.length) await jobs.shift()(); } };
}
const stroke = (page, epoch, n) => ({ page, epoch, tool: 'pen', color: '#1d1d1f', w: 0.004, pts: [n / 10, 0.1, 0.5, n / 10 + 0.1, 0.2, 0.5] });

test('takeBatch 는 앞에서부터 같은 범위 획만 묶는다', async () => {
    const { takeBatch } = await load();
    const q = [{ scope: 'mine' }, { scope: 'mine' }, { scope: 'shared' }, { scope: 'mine' }];
    assert.deepStrictEqual(takeBatch(q).map(x => x.scope), ['mine', 'mine']);
    assert.strictEqual(takeBatch(q, 1).length, 1);
    assert.deepStrictEqual(takeBatch([]), []);
});

test('섞인 대기열은 범위별로 나눠 보내고, 각 묶음의 meta.scope 가 획의 범위와 같다', async () => {
    const { createSendQueue } = await load();
    const clock = manualClock(); const sent = [];
    const sq = createSendQueue({ send: async (list, meta) => { sent.push({ scope: meta.scope, n: list.length }); }, ...clock });
    sq.push({ tmp: 'a', s: stroke(1, 0, 1), scope: 'mine' });
    sq.push({ tmp: 'b', s: stroke(1, 0, 2), scope: 'shared' });
    sq.push({ tmp: 'c', s: stroke(1, 0, 3), scope: 'mine' });
    await clock.run();
    assert.deepStrictEqual(sent, [{ scope: 'mine', n: 1 }, { scope: 'shared', n: 1 }, { scope: 'mine', n: 1 }]);
    assert.strictEqual(sq.pending(), 0);
});

test('전송이 끊긴 사이 모드가 바뀌어도 각자 획은 각자 범위로 간다(공개 전송 0건)', async () => {
    const { createSendQueue } = await load();
    const clock = manualClock(); const sent = []; let fails = 2;
    let mode = 'mine';   // 화면의 지금 모드(바뀌어도 대기열은 따르지 않아야 한다)
    const sq = createSendQueue({
        send: async (list, meta) => {
            if (fails-- > 0) throw Object.assign(new Error('net'), { retry: true });
            sent.push({ scope: meta.scope, modeAtSend: mode, pages: list.map(s => s.page) });
        }, ...clock
    });
    sq.push({ tmp: 'm1', s: stroke(3, 2, 1), scope: mode });
    sq.push({ tmp: 'm2', s: stroke(3, 2, 2), scope: mode });
    await clock.run().catch(() => {});        // 첫 시도 실패
    mode = 'shared';                         // 교사가 함께 그리기로 바꿈
    sq.push({ tmp: 's1', s: stroke(4, 0, 3), scope: mode });
    await clock.run();
    const leaked = sent.filter(x => x.scope === 'shared' && x.pages.includes(3));
    assert.strictEqual(leaked.length, 0, '각자 획이 함께로 갔다');
    assert.deepStrictEqual(sent.map(x => x.scope), ['mine', 'shared']);
    assert.deepStrictEqual(sent[0].pages, [3, 3]);   // 그린 순간의 쪽 유지
});

test('재접속(오프라인) 동안 모아 둔 획도 그린 순간의 쪽과 세대 그대로 간다', async () => {
    const { createSendQueue } = await load();
    const clock = manualClock(); const sent = []; let online = false;
    const sq = createSendQueue({ send: async list => { sent.push(...list); }, isOnline: () => online, ...clock });
    sq.push({ tmp: 'x', s: stroke(2, 5, 1), scope: 'shared' });
    await clock.run();
    assert.strictEqual(sent.length, 0);
    online = true; await sq.flush();
    assert.deepStrictEqual(sent.map(s => [s.page, s.epoch]), [[2, 5]]);
});

test('범위 없는 항목은 받지 않는다', async () => {
    const { createSendQueue } = await load();
    const sq = createSendQueue({ send: async () => {}, ...manualClock() });
    assert.throws(() => sq.push({ tmp: 'z', s: stroke(1, 0, 1) }));
});

// ---- 실제 createBoard 로 재현(아스트라 T02 D-T02-2) ----
// 가짜 DOM: canvas, window, ResizeObserver, requestAnimationFrame, navigator. 그리기 결과는 보지 않고 보내는 획만 본다.
function fakeDom() {
    const listeners = {};
    const ctx2d = new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
    const canvas = {
        style: {}, width: 0, height: 0,
        getContext: () => ctx2d,
        getBoundingClientRect: () => ({ width: 1000, height: 750, left: 0, top: 0 }),
        addEventListener: (k, fn) => { (listeners[k] ||= []).push(fn); },
        removeEventListener: () => {},
        setPointerCapture: () => {}
    };
    globalThis.window = { devicePixelRatio: 1, addEventListener: () => {}, removeEventListener: () => {} };
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
    globalThis.requestAnimationFrame = () => 1;
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true, writable: true });
    const fire = (k, x, y, id = 1) => (listeners[k] || []).forEach(fn => fn({ pointerId: id, clientX: x, clientY: y, pressure: 0.5, preventDefault() {} }));
    return { canvas, fire };
}
// 0.35초 묶음 타이머를 손으로 돌리려고 setTimeout 을 잠시 가로챈다
function withTimers() {
    const jobs = []; const real = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms) => { jobs.push({ fn, ms }); return jobs.length; };
    return { async run() { let g = 0; while (jobs.length && g++ < 50) { const j = jobs.shift(); if (j.ms <= 400) await j.fn(); } }, restore() { globalThis.setTimeout = real; } };
}
const drawLine = (fire, x0) => { fire('pointerdown', x0, 100); fire('pointermove', x0 + 50, 150); fire('pointermove', x0 + 100, 200); fire('pointerup', x0 + 100, 200); };

test('[D-T02-2] 각자 그리기로 획을 시작하고 함께로 바뀐 뒤 손을 떼도 함께(shared)로 가지 않는다', async () => {
    const { createBoard } = await load();
    const { canvas, fire } = fakeDom(); const t = withTimers(); const sent = [];
    let mode = 'mine';
    const board = createBoard({ canvas, send: async (list, meta) => { sent.push({ scope: meta.scope, n: list.length }); }, getScope: () => mode });
    fire('pointerdown', 100, 100); fire('pointermove', 150, 150);
    mode = 'shared';                       // 획 도중 교사가 함께 그리기로 바꿈
    board.cancelStroke?.();                // 화면(lesson.js)은 모드가 바뀌면 진행 중 획을 취소한다
    fire('pointermove', 200, 200); fire('pointerup', 200, 200);
    await t.run(); t.restore(); board.destroy();
    assert.strictEqual(sent.filter(x => x.scope === 'shared').length, 0, `각자 시작 획이 함께로 갔다: ${JSON.stringify(sent)}`);
});

test('[D-T02-2] 화면이 취소하지 않아도 획의 범위는 시작할 때 값으로 고정된다', async () => {
    const { createBoard } = await load();
    const { canvas, fire } = fakeDom(); const t = withTimers(); const sent = [];
    let mode = 'mine';
    const board = createBoard({ canvas, send: async (list, meta) => { sent.push({ scope: meta.scope }); }, getScope: () => mode });
    fire('pointerdown', 100, 100); fire('pointermove', 150, 150);
    mode = 'shared';
    fire('pointermove', 200, 200); fire('pointerup', 200, 200);
    await t.run(); t.restore(); board.destroy();
    assert.ok(sent.every(x => x.scope === 'mine'), `손을 뗄 때 범위로 정했다: ${JSON.stringify(sent)}`);
});

test('[D-T02-2] 전송 중 대기열 상한을 넘겨도 아직 보내지 않은 다음 획이 사라지지 않는다', async () => {
    const { createSendQueue } = await load();
    const sent = []; let hold = null;
    const send = list => { if (hold === null) return new Promise(r => { hold = () => { sent.push(...list.map(s => s.pts[0])); r(); }; }); sent.push(...list.map(s => s.pts[0])); return Promise.resolve(); };
    const sq = createSendQueue({ send, max: 3, schedule: () => 0, cancel: () => {} });
    sq.push({ tmp: 'a', s: stroke(1, 0, 1), scope: 'shared' });
    const first = sq.flush();              // 첫 묶음(a) 전송 시작, 아직 끝나지 않음
    for (let i = 2; i <= 5; i++) sq.push({ tmp: 'n' + i, s: stroke(1, 0, i), scope: 'shared' });   // 상한 3 을 넘김
    hold(); await first;
    for (let g = 0; g < 5 && sq.pending(); g++) await sq.flush();
    // 보내는 중이던 a 와 가장 새 획 5 는 반드시 살아야 한다. 상한 때문에 버려지는 것은 보내지 않은 오래된 획뿐이다
    assert.ok(sent.includes(0.1), '전송 중이던 획 a 가 사라졌다');
    // 보내지 않은 2~5 가운데 상한(3)만큼 가장 새 것 3~5 가 남아야 한다(2 는 버려도 됨). 예전에는 전송이 끝날 때 3 이 잘못 지워졌다
    assert.deepStrictEqual(sent.map(v => Math.round(v * 10) / 10), [0.1, 0.3, 0.4, 0.5], `보내지 않은 다음 획이 사라졌다: ${JSON.stringify(sent)}`);
    assert.strictEqual(sq.pending(), 0);
});

test('[D-T02-2] 모드가 바뀌면 이전 범위의 임시 획은 화면 목록에서 빠진다', async () => {
    const { createBoard } = await load();
    const { canvas, fire } = fakeDom(); const t = withTimers();
    let mode = 'mine';
    const board = createBoard({ canvas, send: async () => {}, getScope: () => mode });
    drawLine(fire, 100);
    assert.strictEqual(board.visibleLocal?.().length, 1);
    mode = 'shared'; board.cancelStroke?.();
    assert.strictEqual(board.visibleLocal?.().length, 0, '각자 임시 획이 함께 화면에 섞였다');
    t.restore(); board.destroy();
});

test('[D-T02-2] 쪽을 지워 세대가 바뀌면 진행 중 획은 버려진다(옛 세대로 보내지 않음)', async () => {
    const { createBoard } = await load();
    const { canvas, fire } = fakeDom(); const t = withTimers(); const sent = [];
    const board = createBoard({ canvas, send: async list => { sent.push(...list); }, page: 1, epoch: 0 });
    fire('pointerdown', 100, 100); fire('pointermove', 150, 150);
    board.setPage(1, 1);                   // 쪽 지우기
    fire('pointermove', 200, 200); fire('pointerup', 200, 200);
    drawLine(fire, 300);
    await t.run(); t.restore(); board.destroy();
    assert.ok(sent.every(s => s.epoch === 1), `옛 세대 획이 갔다: ${JSON.stringify(sent.map(s => s.epoch))}`);
});

// ---- 재시도와 묶음(감사 F-7, 409 wrong_page) ----
test('takeBatch 는 쪽이나 세대가 다른 획을 섞지 않는다(앞 쪽의 늦은 획 때문에 새 쪽 획까지 거절되지 않게)', async () => {
    const { takeBatch } = await load();
    const q = [[1, 0], [1, 0], [2, 0], [2, 1]].map(([p, e], i) => ({ scope: 'shared', s: stroke(p, e, i) }));
    assert.deepStrictEqual(takeBatch(q).map(x => x.s.page), [1, 1]);
    assert.strictEqual(takeBatch(q.slice(2)).length, 1);
});

test('409 wrong_page 를 받은 획은 다시 보내지 않고 버리며, 뒤따르는 새 쪽 획은 저장된다', async () => {
    const { createSendQueue } = await load();
    const clock = manualClock(); const calls = [], dropped = [], saved = [];
    const sq = createSendQueue({
        send: async list => {   // 서버처럼: 지금 쪽(2)이 아닌 획이 하나라도 있으면 묶음째 거절
            calls.push(list.map(s => s.page));
            if (list.some(s => s.page !== 2)) throw Object.assign(new Error('다른 쪽'), { status: 409, code: 'wrong_page' });
            saved.push(...list.map(s => s.page));
        }, onError: (e, batch) => dropped.push(e.code, batch.length), ...clock
    });
    sq.push({ tmp: 'a', s: stroke(1, 0, 1), scope: 'shared' });
    sq.push({ tmp: 'b', s: stroke(1, 0, 2), scope: 'shared' });
    sq.push({ tmp: 'c', s: stroke(2, 0, 3), scope: 'shared' });
    await clock.run();
    assert.deepStrictEqual(calls, [[1, 1], [2]], '거절된 묶음은 한 번만 보낸다');
    assert.deepStrictEqual(dropped, ['wrong_page', 2]);
    assert.deepStrictEqual(saved, [2]);
    assert.deepStrictEqual([sq.pending(), sq.failures()], [0, 0]);
});

// 시각이 있는 손 시계: 예약과 취소를 그대로 흉내 낸다
function timedClock() {
    let now = 0, id = 0; const jobs = new Map();
    return {
        schedule: (fn, ms) => { jobs.set(++id, { fn, at: now + ms }); return id; }, cancel: t => { jobs.delete(t); }, size: () => jobs.size,
        async until(end) {
            for (;;) {
                const next = [...jobs.entries()].filter(([, j]) => j.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
                if (!next) break;
                jobs.delete(next[0]); now = next[1].at; await next[1].fn();
            }
            now = end;
        }
    };
}

test('[F-7] 서버가 1분 동안 503 이면 간격이 두 배씩 최대 10초까지 늘고, 이어지면 처음 간격으로 돌아온다', async () => {
    const { createSendQueue, SEND_GAP, BACKOFF_MAX } = await load();
    const c = timedClock(); let down = true, calls = 0, saved = 0;
    const sq = createSendQueue({ send: async l => { calls++; if (down) throw Object.assign(new Error('503'), { retry: true }); saved += l.length; }, ...c });
    sq.push({ tmp: 'a', s: stroke(1, 0, 1), scope: 'shared' });
    await c.until(60000);
    assert.ok(calls <= 11, `1분에 ${calls}번 불렀다(물러남 없으면 171번)`);
    assert.strictEqual(sq.nextDelay(), BACKOFF_MAX);
    sq.push({ tmp: 'b', s: stroke(1, 0, 2), scope: 'shared' });
    assert.strictEqual(c.size(), 1, '새 획을 그려도 물러난 예약을 앞당기지 않는다');
    down = false; await c.until(71000);
    assert.deepStrictEqual([saved, sq.pending(), sq.nextDelay()], [2, 0, SEND_GAP]);
});

test('[F-7] 재시도를 기다리는 중에 online 사건이 여러 번 와도 예약은 하나뿐이다', async () => {
    const { createSendQueue } = await load();
    const c = timedClock();
    const sq = createSendQueue({ send: async () => { throw Object.assign(new Error('net'), { retry: true }); }, ...c });
    sq.push({ tmp: 'a', s: stroke(1, 0, 1), scope: 'shared' });
    for (let i = 0; i < 4; i++) { await sq.flush(); assert.strictEqual(c.size(), 1, `${i + 1}번째 뒤 예약 ${c.size()}개`); }
    sq.destroy(); assert.strictEqual(c.size(), 0);
});

// ---- 수업 화면(lesson.js)을 가짜 DOM 과 가짜 api 로 ----
const tick = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };
const loadLesson = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'lesson.js')).href);
function lessonDom({ width = 1000 } = {}) {
    class El {
        constructor(tag) { this.tag = tag; this.kids = []; this.attrs = {}; this.on = {}; this.style = { setProperty(k, v) { this[k] = v; } }; this.dataset = {}; this.hidden = false; this.classList = { toggle() {}, add() {}, remove() {}, contains: () => false }; }
        setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'hidden') this.hidden = true; }
        getAttribute(k) { return this.attrs[k] ?? null; }
        hasAttribute(k) { return k in this.attrs; }
        removeAttribute(k) { delete this.attrs[k]; }
        append(...n) { this.kids.push(...n); }
        replaceChildren(...n) { this.kids = n; }
        addEventListener(k, fn) { (this.on[k] ||= []).push(fn); }
        removeEventListener() {}
        querySelector() { return null; }
        focus() {}
        getBoundingClientRect() { return { width, height: 0, left: 0, top: 0 }; }
        getContext() { return ctx; }
    }
    const ids = { view: new El('main'), 'topbar-right': new El('div'), toast: new El('div') };
    // frame: 지금 화면에 그려진 것. 지울 때마다 새로 시작한다. images: 바탕 그림과 크기, moves: 획과 도형의 시작점
    const out = { frame: { images: [], moves: [] }, canvas: null, imgs: [], urls: new Map(), revoked: [], toasts: [] };
    Object.defineProperty(ids.toast, 'textContent', { set(v) { out.toasts.push(v); } });
    const ctx = new Proxy({
        clearRect() { out.frame = { images: [], moves: [] }; },
        drawImage(img, x, y, w, h) { out.frame.images.push({ name: img.name, w, h }); },
        moveTo(x, y) { out.frame.moves.push([x, y]); }
    }, { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
    globalThis.Node = El;
    globalThis.document = { createElement: t => { const e = new El(t); if (t === 'canvas') out.canvas = e; return e; }, createTextNode: s => Object.assign(new El('#text'), { text: s }), getElementById: i => ids[i] || null, addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' };
    globalThis.window = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {}, scrollTo() {}, confirm: () => true };
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
    globalThis.requestAnimationFrame = fn => { fn(); return 0; };
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true, writable: true });
    const realCreate = URL.createObjectURL, realRevoke = URL.revokeObjectURL;
    URL.createObjectURL = b => { const u = 'blob:' + b.name + ':' + out.urls.size; out.urls.set(u, b); return u; };
    URL.revokeObjectURL = u => { out.revoked.push(u); };
    globalThis.Image = class { set src(u) { const b = out.urls.get(u); Object.assign(this, { name: b.name, naturalWidth: b.w, naturalHeight: b.h }); out.imgs.push(this); } };
    out.restore = () => { URL.createObjectURL = realCreate; URL.revokeObjectURL = realRevoke; for (const k of ['document', 'Node', 'Image']) delete globalThis[k]; };
    out.fire = (k, x, y) => (out.canvas.on[k] || []).forEach(fn => fn({ pointerId: 1, clientX: x, clientY: y, pressure: 0.5, preventDefault() {} }));
    return out;
}
// 구독은 gate 를 열 때까지 늦게 이어진다(Firebase SDK 를 처음 불러오는 동안)
function lessonApi({ gated = false, strokes = async () => ({}) } = {}) {
    const subs = [], blobs = []; let open; const gate = gated ? new Promise(r => { open = r; }) : Promise.resolve();
    const sub = (p, opt, cb) => {
        const s = { path: p, page: opt?.where?.[0]?.[2], cb, live: false }; subs.push(s);
        const ready = p === 'class_lessons/L' ? Promise.resolve() : gate;
        return ready.then(() => { s.live = true; return () => { s.live = false; }; });
    };
    return {
        subs, blobs, open: () => open?.(),
        live: re => subs.filter(s => s.live && re.test(s.path)), last: re => subs.filter(s => re.test(s.path)).at(-1),
        lesson: l => subs.find(s => s.path === 'class_lessons/L').cb(l),
        watchDoc: (p, cb) => sub(p, null, cb), watchQuery: (p, opt, cb) => sub(p, opt, cb),
        pageBlob: (lid, page) => new Promise((res, rej) => blobs.push({ page, res, rej })),
        passValue: () => 'x',
        studentCall: (m, p, body) => (p.endsWith('/strokes') ? strokes(body) : Promise.resolve({})),
        teacherPost: (p, body) => (p.endsWith('/strokes') ? strokes(body) : Promise.resolve({}))
    };
}
const onPage = (n, extra = {}) => ({ rid: 'R', status: 'live', mode: 'shared', page: n, revealed: [1, 2, 3, 4, 5], step: { id: 's' + n, kind: 'page', pageNo: n }, ...extra });
async function openLesson(api, { role = 'student', first = onPage(1) } = {}) {
    const { mountLesson } = await loadLesson();
    const m = mountLesson({ role, room: { rid: 'R', name: '반', seats: 5 }, lid: 'L', no: 3, sid: 'S', api, onExit: () => {} });
    await Promise.resolve(); api.lesson(first);
    await tick();
    return m;
}

test('[F-8] SDK 를 불러오는 사이 쪽이 1, 2, 1 로 바뀌어도 지금 쪽 구독만 하나씩 남고, 나가면 모두 닫힌다', async () => {
    const dom = lessonDom(), api = lessonApi({ gated: true });
    const m = await openLesson(api);
    try {
        api.lesson(onPage(2)); api.lesson(onPage(1));
        assert.strictEqual(api.subs.filter(s => s.path === 'class_lessons/L/strokes').length, 3);
        api.open(); await tick();
        assert.deepStrictEqual(api.live(/\/strokes$/).map(s => s.page), [1], '겹친 판서 구독이 남았다');
        assert.deepStrictEqual(api.live(/\/pages\//).map(s => s.path), ['class_lessons/L/pages/p1'], '겹친 세대 구독이 남았다');
    } finally { m.cleanup(); dom.restore(); }
    assert.strictEqual(api.live(/./).length, 0, '나간 뒤 남은 구독: ' + api.live(/./).map(s => s.path));
});

test('[F-8] 구독이 이어지기 전에 화면을 나가도 늦게 열린 구독이 남지 않는다(교사와 학생)', async () => {
    for (const role of ['student', 'teacher']) {
        const dom = lessonDom(), api = lessonApi({ gated: true });
        const m = await openLesson(api, { role });
        m.cleanup(); api.open(); await tick(); await tick();
        dom.restore();
        assert.deepStrictEqual(api.live(/./).map(s => s.path), [], role);
    }
});

test('바탕 그림: 쪽을 넘기면 앞 쪽 그림을 바로 걷고, 늦게 온 앞 쪽 그림은 깔지 않는다', async () => {
    const dom = lessonDom(), api = lessonApi();
    const m = await openLesson(api);
    const names = () => dom.frame.images.map(i => i.name);
    try {
        api.blobs[0].res({ name: 'p1', w: 400, h: 300 }); await tick();
        dom.imgs[0].onload(); assert.deepStrictEqual(names(), ['p1']);
        api.lesson(onPage(2));
        assert.deepStrictEqual(names(), [], '2쪽 그림이 오기 전에 1쪽 그림이 남아 있다');
        api.lesson(onPage(3));
        api.blobs[2].res({ name: 'p3', w: 300, h: 400 }); await tick(); dom.imgs[1].onload();
        api.blobs[1].res({ name: 'p2', w: 400, h: 300 }); await tick();   // 2쪽 그림이 3쪽 뒤에 도착
        assert.deepStrictEqual(names(), ['p3']);
        // 받기는 끝났고 풀기(onload)만 늦은 그림도 마찬가지
        api.lesson(onPage(4)); api.blobs[3].res({ name: 'p4', w: 400, h: 300 }); await tick();
        const late = dom.imgs.at(-1); api.lesson(onPage(5)); late.onload();
        assert.deepStrictEqual(names(), []);
        api.blobs[4].rej(Object.assign(new Error('없음'), { status: 404 })); await tick();
        assert.deepStrictEqual(names(), [], '자료 없는 쪽은 흰 바탕');
    } finally { m.cleanup(); dom.restore(); }
    assert.deepStrictEqual([...dom.urls.keys()].sort(), [...new Set(dom.revoked)].sort(), '그림 주소는 모두 돌려준다');
});

test('바탕 그림: 공개 전 쪽은 부르지 않고, 공개되면 받고, 끊기면 간격을 늘려 다시 받는다', async () => {
    const dom = lessonDom(), api = lessonApi();
    const real = globalThis.setTimeout, waits = []; let retry = null;
    const m = await openLesson(api, { first: onPage(1, { revealed: [] }) });
    try {
        assert.strictEqual(api.blobs.length, 0);
        globalThis.setTimeout = (fn, ms) => { if (ms >= 3000) { waits.push(ms); retry = fn; return 0; } return real(fn, ms); };
        api.lesson(onPage(1)); assert.strictEqual(api.blobs.length, 1);
        for (let i = 0; i < 5; i++) { api.blobs.at(-1).rej(Object.assign(new Error('503'), { status: 503 })); await tick(); retry(); }
        assert.deepStrictEqual(waits.splice(0), [3000, 6000, 12000, 24000, 30000]);
        assert.strictEqual(api.blobs.length, 6);
        const old = retry; api.lesson(onPage(2));
        old(); assert.strictEqual(api.blobs.length, 7, '넘어간 뒤 앞 쪽의 다시 받기는 돌지 않는다');
        api.blobs.at(-1).rej(Object.assign(new Error('503'), { status: 503 })); await tick();
        assert.deepStrictEqual(waits.splice(0), [3000], '쪽이 바뀌면 처음 간격부터');
        api.lesson(onPage(3)); api.blobs.at(-1).rej(Object.assign(new Error('없음'), { status: 404 })); await tick();
        assert.deepStrictEqual(waits, [], '자료 없는 쪽은 다시 묻지 않는다');
    } finally { globalThis.setTimeout = real; m.cleanup(); dom.restore(); }
});

test('바탕 비율이 바뀌어도(가로 쪽, 세로 쪽) 교사와 학생 화면에서 획이 자료의 같은 자리에 있다', async () => {
    // 교사(폭 1200)가 세로 자료 위에 그린 획을 학생(폭 600)이 받는다. 그림이 오기 전후 모두 자료에 대한 비율이 같아야 한다
    let sent = null;
    const run = async (role, width, act) => {
        const dom = lessonDom({ width }), api = lessonApi({ strokes: async b => { sent = b.strokes[0]; return {}; } });
        const m = await openLesson(api, { role });
        try { return await act(dom, api); } finally { m.cleanup(); dom.restore(); }
    };
    const show = async (dom, api, i, w, h) => { api.blobs[i].res({ name: 'x', w, h }); await tick(); dom.imgs.at(-1).onload(); };
    await run('teacher', 1200, async (dom, api) => {
        await show(dom, api, 0, 1600, 900);                        // 1쪽은 가로
        api.lesson(onPage(2)); await show(dom, api, 1, 1000, 1400);   // 2쪽은 세로: 높이 1680
        assert.strictEqual(dom.canvas.style.height, '1680px');
        assert.strictEqual(dom.canvas.style['--ar'], '1.4', '종이 폭을 정하는 값도 같은 비율');
        dom.fire('pointerdown', 300, 420); dom.fire('pointermove', 600, 840); dom.fire('pointerup', 600, 840);
        await new Promise(r => setTimeout(r, 450));
    });
    assert.strictEqual(sent.page, 2);
    assert.deepStrictEqual(sent.pts.slice(0, 2), [0.25, 0.25]);
    const { shapePoints } = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'shapes.js')).href);
    const tri = { page: 2, epoch: 0, tool: 'shape', color: '#2F6FEB', w: 0.004, kind: 'tri', x1: 0.25, y1: 0.25, x2: 0.5, y2: 0.5 };
    const seen = {};
    for (const [role, width] of [['teacher', 1200], ['student', 600]]) await run(role, width, async (dom, api) => {
        api.lesson(onPage(2));
        api.last(/L\/strokes$/).cb([{ ...tri, id: 'k1' }]);
        await show(dom, api, 1, 1000, 1400);
        const img = dom.frame.images[0], [x, y] = dom.frame.moves[0];
        assert.ok(Math.abs(img.h / img.w - 1.4) < 1e-9, '그림이 제 비율로 깔린다');
        seen[role] = [x / img.w, y / img.h].map(v => Math.round(v * 1e6) / 1e6);
    });
    assert.deepStrictEqual(seen.student, seen.teacher);
    assert.deepStrictEqual(seen.teacher, shapePoints(tri, 1.4)[0].map(v => Math.round(v * 1e6) / 1e6));
});

test('앞 쪽의 늦은 획이 stale_epoch 로 거절돼도 지금 쪽의 세대와 판서는 그대로다', async () => {
    let reject = null;
    const dom = lessonDom(), api = lessonApi({ strokes: () => new Promise((_, rej) => { reject = rej; }) });
    const m = await openLesson(api);
    try {
        dom.fire('pointerdown', 100, 100); dom.fire('pointermove', 300, 300); dom.fire('pointerup', 300, 300);
        await new Promise(r => setTimeout(r, 450));
        api.lesson(onPage(2));
        api.last(/L\/strokes$/).cb([{ id: 'k1', page: 2, epoch: 0, tool: 'shape', kind: 'line', color: '#2F6FEB', w: 0.004, x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.5 }]);
        assert.strictEqual(dom.frame.moves.length, 1);
        reject(Object.assign(new Error('지워짐'), { status: 409, code: 'stale_epoch', extra: { page: 1, epoch: 3 } })); await tick();
        assert.strictEqual(dom.frame.moves.length, 1, '2쪽 판서가 화면에서 사라졌다');
    } finally { m.cleanup(); dom.restore(); }
});

test('학생 화면: wrong_page 거절은 다시 보내지 않고 안내는 잇달아 뜨지 않는다', async () => {
    let calls = 0;
    const dom = lessonDom(), api = lessonApi({ strokes: async () => { calls++; throw Object.assign(new Error('선생님이 다른 쪽으로 넘겼어요.'), { status: 409, code: 'wrong_page', extra: { page: 2 } }); } });
    const m = await openLesson(api);
    try {
        for (let i = 0; i < 2; i++) {
            dom.fire('pointerdown', 100, 100); dom.fire('pointermove', 300, 300); dom.fire('pointerup', 300, 300);
            await new Promise(r => setTimeout(r, 450));
        }
        await new Promise(r => setTimeout(r, 900));
        assert.strictEqual(calls, 2, '획마다 한 번만 보낸다');
        assert.strictEqual(dom.toasts.filter(t => /다른 쪽/.test(t)).length, 1);
        assert.strictEqual(dom.frame.moves.length, 0, '거절된 획은 화면에서도 걷는다');
    } finally { m.cleanup(); dom.restore(); }
});
