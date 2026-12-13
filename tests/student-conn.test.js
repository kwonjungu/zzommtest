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

// 선생님 수업 끝내기(R4-17): 닫기 단추의 응답보다 구독의 '끝남'이 먼저 와도 정리와 요약 화면은 한 번만
const loadLesson = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'lesson.js')).href);
test('같은 창에서 닫을 때 구독이 먼저 와도 끝내기는 한 번, 다른 창 알림은 없다', async () => {
    const { teacherEnd } = await loadLesson();
    const log = [], e = teacherEnd({ cleanup: () => log.push('clean'), toast: m => log.push(m), onExit: () => log.push('exit') });
    e.begin(); e.seen(); e.closed();
    assert.deepStrictEqual(log, ['clean', '수업을 닫았어요.', 'exit']);
});
test('다른 창에서 닫으면 그렇게 알리고, 닫기가 실패하면 다시 다른 창 알림으로 돌아간다', async () => {
    const { teacherEnd } = await loadLesson();
    const log = [], e = teacherEnd({ cleanup: () => log.push('clean'), toast: m => log.push(m), onExit: () => log.push('exit') });
    e.begin(); e.fail(); e.seen(); e.seen(); e.closed();
    assert.deepStrictEqual(log, ['clean', '다른 창에서 수업을 닫았어요.', 'exit']);
});

// 공용 기기(R4-05): 수업이 끝나면 출입증을 지우고 다음 수업은 개인 코드로. 개인 기기 반만 그대로 기다린다
test('수업이 끝난 뒤: 공용 기기는 출입증을 지우고 코드 화면, 개인 기기는 다음 수업 기다리기', async () => {
    const { afterEnded } = await load();
    assert.strictEqual(afterEnded({ pass: 'x', personal: false }), 'code');
    assert.strictEqual(afterEnded({ pass: 'x' }), 'code');
    assert.strictEqual(afterEnded(null), 'code');
    assert.strictEqual(afterEnded({ pass: 'x', personal: true }), 'wait');
});
test('다시 들어갈 때 앞 학생의 번호와 별명을 묻는 화면이 없다(같은 탭 새로 고침은 그대로 이어 들어간다)', () => {
    const src = require('node:fs').readFileSync(path.join(__dirname, '..', 'public', 'student.js'), 'utf8');
    assert.ok(!/whoView|맞나요/.test(src));
    assert.match(src, /if \(resume\) return resumeFlow\(\);/);
});

test('R4-1: 심장 박동이 401 이면 한 번 알리고 멈춘다(내보낸 학생이 판서판에 남지 않게)', async () => {
    const { startHeartbeat } = await import('../public/seats.js');
    let denied = 0, sent = 0;
    const hb = startHeartbeat({ send: async () => { sent++; throw Object.assign(new Error('x'), { status: 401 }); }, onDenied: () => denied++, setI: () => 0, clearI: () => {}, setT: () => 0, clearT: () => {}, doc: null, win: null, nav: null, now: () => 1e9 });
    await new Promise(r => setTimeout(r, 10));
    await hb.beat();
    assert.strictEqual(denied, 1); assert.strictEqual(sent, 1);
});
