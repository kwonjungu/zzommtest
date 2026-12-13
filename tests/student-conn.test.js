'use strict';
// 학생 화면 끊김 판단: 막힌 뒤 할 일 고르기, 끊긴 동안에만 확인하기
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const load = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'student.js')).href);
const tick = () => new Promise(r => setImmediate(r));

// 손으로 돌리는 시계와 창
function rig({ probe, onLine = true, hidden = false } = {}) {
    const timers = new Map(), win = new EventTarget(), seen = [], doc = { hidden };
    let id = 0, probes = 0;
    return {
        win, seen, doc, timers, get probes() { return probes; },
        opt: {
            win, doc, nav: { onLine }, paint: k => seen.push(k), probe: async () => { probes++; return probe(); },
            setT: (f, ms) => { timers.set(++id, { f, ms }); return id; }, clearT: t => timers.delete(t)
        },
        async fire() { const l = [...timers]; timers.clear(); for (const [, t] of l) t.f(); await tick(); await tick(); }
    };
}
const net = () => { throw Object.assign(new Error('x'), { code: 'network', status: 0 }); };

test('막힌 뒤: 수업이 열려 있으면 다시 들어가고, 1분 안에 또 막히면 멈춘다', async () => {
    const { afterBlocked } = await load();
    const none = { lid: '', at: 0 };
    assert.strictEqual(afterBlocked({ lid: 'a', live: '', last: none, now: 1e6 }), 'ended');
    assert.strictEqual(afterBlocked({ lid: 'a', live: 'a', last: none, now: 1e6 }), 'enter');
    assert.strictEqual(afterBlocked({ lid: 'a', live: 'a', last: { lid: 'a', at: 1e6 - 59000 }, now: 1e6 }), 'stuck');
    assert.strictEqual(afterBlocked({ lid: 'a', live: 'a', last: { lid: 'a', at: 1e6 - 61000 }, now: 1e6 }), 'enter');
    assert.strictEqual(afterBlocked({ lid: 'a', live: 'a', last: { lid: 'z', at: 1e6 }, now: 1e6 }), 'enter');
    assert.strictEqual(afterBlocked({ lid: 'a', live: 'b', last: { lid: 'a', at: 1e6 }, now: 1e6 }), 'enter');
});
test('이어져 있으면 확인 요청을 하나도 보내지 않는다', async () => {
    const { createConn } = await load(), r = rig({ probe: () => ({}) });
    const c = createConn(r.opt); c.up();
    assert.strictEqual(r.timers.size, 0); assert.deepStrictEqual(r.seen, []);
});
test('끊기면 10초 넘는 간격으로 확인하고, 이어지면 알린 뒤 지운다', async () => {
    const { createConn } = await load(); let on = false; const r = rig({ probe: () => (on ? {} : net()) });
    const c = createConn(r.opt); c.fail(); c.fail();
    assert.deepStrictEqual(r.seen, ['down']);
    assert.strictEqual(r.timers.size, 1); assert.ok([...r.timers.values()][0].ms >= 10000);
    await r.fire(); assert.strictEqual(r.timers.size, 1); assert.deepStrictEqual(r.seen, ['down']);
    on = true; await r.fire(); assert.deepStrictEqual(r.seen, ['down', 'back']);
    await r.fire(); assert.deepStrictEqual(r.seen, ['down', 'back', '']); assert.strictEqual(r.probes, 2);
});
test('화면이 안 보이면 확인하지 않고, 서버가 오류로 답해도 이어진 것이다', async () => {
    const { createConn } = await load(), r = rig({ hidden: true, probe: () => { throw Object.assign(new Error('x'), { code: 'http_503', status: 503 }); } });
    createConn(r.opt); r.win.dispatchEvent(new Event('offline'));
    await r.fire(); assert.strictEqual(r.probes, 0);
    r.doc.hidden = false; await r.fire(); assert.deepStrictEqual(r.seen, ['down', 'back']);
});
test('멈추면 시계와 처리기를 남기지 않는다', async () => {
    const { createConn } = await load(), r = rig({ onLine: false, probe: net });
    const c = createConn(r.opt); assert.deepStrictEqual(r.seen, ['down']);
    c.stop(); assert.strictEqual(r.timers.size, 0);
    r.win.dispatchEvent(new Event('offline')); c.fail(); assert.strictEqual(r.timers.size, 0);
});
