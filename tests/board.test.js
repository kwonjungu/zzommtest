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
