'use strict';
// 학생 풀이 보기(public/monitor.js)의 구독 관리: 묶음 넘김, 쪽 바뀜, 닫기 뒤 남은 구독 0, 늦게 온 구독 닫기, 지우기 세대 거르기. 가짜 api 로 시험한다.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const load = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'monitor.js')).href);
const settle = () => new Promise(r => setImmediate(r));

// 가짜 api: 열린 구독을 모두 적어 둔다. hold 면 release() 할 때까지 구독이 열리지 않는다
function fakeApi({ hold = false } = {}) {
    const subs = [], waiting = [];
    const open = (p, opt, onData, onDenied) => {
        const s = { path: p, opt, push: onData, deny: onDenied, on: false, offs: 0 };
        subs.push(s);
        return new Promise(res => {
            const go = () => { s.on = true; res(() => { s.on = false; s.offs++; }); };
            if (hold) waiting.push(go); else go();
        });
    };
    return {
        subs, live: () => subs.filter(s => s.on).map(s => s.path).sort(),
        release: () => { for (const go of waiting.splice(0)) go(); },
        at: p => subs.filter(s => s.path === p).at(-1),
        watchQuery: open, watchDoc: (p, ok, no) => open(p, null, ok, no)
    };
}
const ids = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => 's' + (a + i));

test('보이는 학생만, 지금 쪽만 구독한다', async () => {
    const { createWatcher } = await load();
    const api = fakeApi(), w = createWatcher({ api, lid: 'L' });
    w.want(3, ['a', '', undefined, 'a']); await settle();
    assert.deepStrictEqual(api.live(), ['class_lessons/L/mine/a/pages/p3', 'class_lessons/L/mine/a/strokes']);
    assert.deepStrictEqual(api.at('class_lessons/L/mine/a/strokes').opt, { where: [['page', '==', 3]] });
});

test('묶음을 넘기면 앞 묶음 구독은 0, 그대로 보이는 학생은 다시 읽지 않는다', async () => {
    const { createWatcher } = await load();
    const api = fakeApi(), w = createWatcher({ api, lid: 'L' });
    w.want(1, ids(1, 12)); await settle();
    assert.strictEqual(api.live().length, 24);
    w.want(1, ids(13, 24)); await settle();
    assert.strictEqual(api.live().length, 24);
    assert.ok(!api.live().some(p => /mine\/s([1-9]|1[0-2])\//.test(p)));
    const n = api.subs.length;
    w.want(1, ids(13, 24).reverse()); await settle();
    assert.strictEqual(api.subs.length, n);
});

test('쪽이 바뀌면 모두 새로 열고 앞 쪽의 늦은 결과는 버린다', async () => {
    const { createWatcher } = await load();
    const api = fakeApi(), w = createWatcher({ api, lid: 'L' });
    w.want(1, ['a']); await settle();
    const old = api.at('class_lessons/L/mine/a/strokes');
    w.want(2, ['a']); await settle();
    assert.deepStrictEqual(api.live(), ['class_lessons/L/mine/a/pages/p2', 'class_lessons/L/mine/a/strokes']);
    api.at('class_lessons/L/mine/a/strokes').push([]); api.at('class_lessons/L/mine/a/pages/p2').push(null);
    old.push([{ id: 'x', page: 1, epoch: 0 }]);
    assert.deepStrictEqual(w.strokes('a'), []);
});

test('닫으면 남은 구독 0, 닫은 뒤 늦게 열린 구독도 바로 닫는다', async () => {
    const { createWatcher } = await load();
    const api = fakeApi(), w = createWatcher({ api, lid: 'L' });
    w.want(1, ids(1, 12)); await settle(); w.close();
    assert.deepStrictEqual(api.live(), []);
    assert.ok(api.subs.every(s => s.offs === 1));
    w.want(1, ['a']); assert.strictEqual(w.size(), 0);

    const late = fakeApi({ hold: true }), w2 = createWatcher({ api: late, lid: 'L' });
    w2.want(1, ids(1, 3)); w2.want(2, ids(1, 3)); w2.close();
    late.release(); await settle();
    assert.strictEqual(late.subs.length, 12);
    assert.deepStrictEqual(late.live(), []);
});

test('지금 세대의 선만 보이고, 세대를 알기 전에는 아무 선도 주지 않는다', async () => {
    const { createWatcher } = await load();
    const api = fakeApi(), w = createWatcher({ api, lid: 'L' });
    w.want(1, ['a']); await settle();
    api.at('class_lessons/L/mine/a/strokes').push([{ id: 'old' }, { id: 'now', epoch: 2 }]);
    assert.strictEqual(w.strokes('a'), null);
    api.at('class_lessons/L/mine/a/pages/p1').push({ epoch: 2 });
    assert.deepStrictEqual(w.strokes('a').map(s => s.id), ['now']);
    api.at('class_lessons/L/mine/a/pages/p1').push({ epoch: 3 });
    assert.deepStrictEqual(w.strokes('a'), []);
});

test('구독이 끊기면 짝 구독도 닫고 한 번만 다시 연다. 그사이 닫으면 다시 열지 않는다', async () => {
    const { createWatcher } = await load();
    const jobs = new Map(); let n = 0;
    const clock = { setT: fn => { jobs.set(++n, fn); return n; }, clearT: id => jobs.delete(id) };
    const api = fakeApi(), w = createWatcher({ api, lid: 'L', ...clock });
    w.want(1, ['a']); await settle();
    api.subs[0].deny(new Error('x'), 'other'); api.subs[1].deny(new Error('x'), 'other');
    assert.ok(w.failed('a')); assert.deepStrictEqual(api.live(), []); assert.strictEqual(jobs.size, 1);
    const [[id, fn]] = jobs; jobs.delete(id); fn(); await settle();
    assert.ok(!w.failed('a')); assert.strictEqual(api.live().length, 2);
    api.at('class_lessons/L/mine/a/strokes').deny(new Error('x'));
    w.close(); assert.strictEqual(jobs.size, 0); assert.deepStrictEqual(api.live(), []);
});

test('재접속 실패가 이어지면 대기 간격을 늘리고 최대 30초로 멈춘다', async () => {
    const { createWatcher } = await load();
    const timers = new Map(); let id = 0;
    const clock = {
        setT: (fn, ms) => { const key = ++id; timers.set(key, { fn, ms }); return key; },
        clearT: key => timers.delete(key)
    };
    const api = fakeApi(), w = createWatcher({ api, lid: 'L', ...clock });
    w.want(1, ['a']); await settle();
    const delays = [];
    for (const expected of [5000, 10000, 20000, 30000, 30000]) {
        api.at('class_lessons/L/mine/a/strokes').deny(new Error('offline'));
        assert.strictEqual(timers.size, 1, '짝 구독이 연속 실패해도 재시도 하나만 둔다');
        const [[key, timer]] = timers;
        delays.push(timer.ms);
        assert.strictEqual(timer.ms, expected);
        timers.delete(key); timer.fn(); await settle();
    }
    assert.deepStrictEqual(delays, [5000, 10000, 20000, 30000, 30000]);
    w.close(); assert.strictEqual(timers.size, 0); assert.deepStrictEqual(api.live(), []);
});

test('화면이 숨겨져 있으면 실패한 구독을 다시 열지 않고 돌아올 때 한 번만 연다', async () => {
    const { createWatcher } = await load();
    const timers = new Map(); let id = 0, visible = true;
    const clock = {
        setT: (fn, ms) => { const key = ++id; timers.set(key, { fn, ms }); return key; },
        clearT: key => timers.delete(key)
    };
    const api = fakeApi(), w = createWatcher({ api, lid: 'L', isVisible: () => visible, ...clock });
    w.want(1, ['a']); await settle();
    api.at('class_lessons/L/mine/a/strokes').deny(new Error('offline'));
    const [[key, timer]] = timers;
    timers.delete(key); visible = false; timer.fn(); await settle();
    assert.strictEqual(api.subs.length, 2, '숨겨진 화면에서는 새 구독을 열지 않는다');
    assert.deepStrictEqual(api.live(), []);
    visible = true; w.resume(); await settle();
    assert.strictEqual(api.subs.length, 4, '화면으로 돌아올 때 묶음마다 한 번만 다시 연다');
    assert.strictEqual(api.live().length, 2);
    w.close(); assert.deepStrictEqual(api.live(), []);
});

test('손든 학생 먼저: 손든 차례, 그다음 번호 차례', async () => {
    const { orderSeats } = await load();
    const s = [{ no: 1, hand: 0 }, { no: 2, hand: 2 }, { no: 3, hand: 0 }, { no: 4, hand: 1 }];
    assert.deepStrictEqual(orderSeats(s, true).map(x => x.no), [4, 2, 1, 3]);
    assert.deepStrictEqual(orderSeats(s, false).map(x => x.no), [1, 2, 3, 4]);
});
