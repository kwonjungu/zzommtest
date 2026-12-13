'use strict';
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { createFakeFb } = require('./fakes/fake-fb');
const { createFakeRedis } = require('./fakes/fake-redis');
const { createFakeAuth } = require('./fakes/fake-auth');
const { createRouter } = require('../lib/people');

const RID = 'rabcdefghijkl', LID = 'labcdefghijkl', OTHER_LID = 'lzzzzzzzzzzzz';

async function setup({ clock = { t: 1_800_000_000_000 }, lesson = {} } = {}) {
    const fb = createFakeFb(), redis = createFakeRedis();
    const now = () => clock.t;
    await fb.set(`class_lessons/${LID}`, { rid: RID, status: 'live', closeAt: clock.t + 3 * 3600000, ...lesson });
    await fb.set(`class_lessons/${OTHER_LID}`, { rid: 'rotherroomxxx', status: 'live', closeAt: clock.t + 3600000 });
    await fb.set(`class_rooms/${RID}/access/now`, { liveLid: LID, seats: { 3: { ver: 1, sid: 'sstudent0003x' } } });
    await fb.set(`class_rooms/rotherroomxxx/access/now`, { liveLid: OTHER_LID, seats: {} });
    const app = express();
    app.use('/api', createRouter({ fb, redis, auth: createFakeAuth({ fb }), now }));
    const srv = app.listen(0);
    const base = `http://127.0.0.1:${srv.address().port}/api`;
    const post = (path, body, no = 3, sid = 'sstudent0003x') => fetch(base + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Test-Student': `${RID}:${no}:${sid}:1` }, body: JSON.stringify(body || {})
    });
    return { fb, redis, clock, srv, post, base };
}

test('heartbeat 가 people/{no} 를 쓴다(쪽, 이탈)', async () => {
    const t = await setup();
    try {
        const r = await t.post(`/lessons/${LID}/heartbeat`, { page: 2, hidden: true });
        assert.strictEqual(r.status, 200);
        const p = await t.fb.get(`class_lessons/${LID}/people/3`);
        assert.strictEqual(p.page, 2); assert.strictEqual(p.hidden, true); assert.strictEqual(p.left, false);
        assert.strictEqual(p.seenAt, t.clock.t); assert.strictEqual(p.sid, 'sstudent0003x');
    } finally { t.srv.close(); }
});

test('나가기 신호는 left 와 seenAt 0', async () => {
    const t = await setup();
    try {
        await t.post(`/lessons/${LID}/heartbeat`, { leaving: true, hidden: true });
        const p = await t.fb.get(`class_lessons/${LID}/people/3`);
        assert.strictEqual(p.left, true); assert.strictEqual(p.seenAt, 0); assert.strictEqual(p.hidden, false);
    } finally { t.srv.close(); }
});

test('heartbeat 는 같은 학생 분당 6번까지, 넘으면 429 와 Retry-After', async () => {
    const t = await setup();
    try {
        for (let i = 0; i < 6; i++) assert.strictEqual((await t.post(`/lessons/${LID}/heartbeat`, {})).status, 200);
        const r = await t.post(`/lessons/${LID}/heartbeat`, {});
        assert.strictEqual(r.status, 429);
        assert.ok(Number(r.headers.get('retry-after')) >= 1);
        // 다른 학생은 따로 센다
        assert.strictEqual((await t.post(`/lessons/${LID}/heartbeat`, {}, 4, 'sstudent0004x')).status, 200);
        // 다음 분에는 다시 된다
        t.clock.t += 60000;
        assert.strictEqual((await t.post(`/lessons/${LID}/heartbeat`, {})).status, 200);
    } finally { t.srv.close(); }
});

test('다른 반 수업, 닫힌 수업, 자동 닫기 지난 수업에는 쓰지 못한다', async () => {
    const t = await setup();
    try {
        assert.strictEqual((await t.post(`/lessons/${OTHER_LID}/heartbeat`, {})).status, 403);
        await t.fb.update(`class_lessons/${LID}`, { status: 'ended' });
        assert.strictEqual((await t.post(`/lessons/${LID}/heartbeat`, {})).status, 409);
        await t.fb.update(`class_lessons/${LID}`, { status: 'live' });
        t.clock.t += 3 * 3600000 + 1;
        const r = await t.post(`/lessons/${LID}/heartbeat`, {});
        assert.strictEqual(r.status, 409); assert.strictEqual((await r.json()).error, 'lesson_closed');
        assert.strictEqual(await t.fb.get(`class_lessons/${LID}/people/3`), null);
    } finally { t.srv.close(); }
});

test('출입증 없으면 401, 잘못된 수업 id 는 404', async () => {
    const t = await setup();
    try {
        const r = await fetch(`${t.base}/lessons/${LID}/heartbeat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        assert.strictEqual(r.status, 401);
        assert.strictEqual((await t.post(`/lessons/NOPE/heartbeat`, {})).status, 404);
    } finally { t.srv.close(); }
});

test('sendBeacon 처럼 본문 pass 를 X-Class-Pass 헤더로 옮긴다', async () => {
    const fb = createFakeFb(), redis = createFakeRedis();
    await fb.set(`class_lessons/${LID}`, { rid: RID, status: 'live', closeAt: Date.now() + 3600000 });
    await fb.set(`class_rooms/${RID}/access/now`, { liveLid: LID, seats: {} });
    let seen = null;
    const auth = { student: () => (req, res, next) => { seen = req.get('X-Class-Pass'); req.student = { rid: RID, no: 5, sid: 'sstudent0005x', ver: 1 }; next(); } };
    const app = express(); app.use('/api', createRouter({ fb, redis, auth }));
    const srv = app.listen(0);
    try {
        const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/lessons/${LID}/heartbeat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pass: 'PASS123', leaving: true }) });
        assert.strictEqual(r.status, 200); assert.strictEqual(seen, 'PASS123');
    } finally { srv.close(); }
});

test('손들기와 내리기는 hands/{sid}', async () => {
    const t = await setup();
    try {
        assert.strictEqual((await t.post(`/lessons/${LID}/hand`, { up: true })).status, 200);
        assert.deepStrictEqual(await t.fb.get(`class_lessons/${LID}/hands/sstudent0003x`), { no: 3, at: t.clock.t });
        assert.strictEqual((await t.post(`/lessons/${LID}/hand`, { up: false })).status, 200);
        assert.strictEqual(await t.fb.get(`class_lessons/${LID}/hands/sstudent0003x`), null);
    } finally { t.srv.close(); }
});

test('R3-7: 번호 주인이 바뀐 뒤 늦게 도착한 옛 학생의 신호는 남지 않는다', async () => {
    const t = await setup();
    try {
        await t.fb.update(`class_rooms/${RID}/access/now`, { seats: { 3: { ver: 2, sid: 'snewstudent03' } } });
        const r = await t.post(`/lessons/${LID}/hand`, { signal: 'help' });
        assert.strictEqual(r.status, 401);
        assert.strictEqual((await t.fb.list(`class_lessons/${LID}/hands`, {})).docs.length, 0);
    } finally { t.srv.close(); }
});

test('실제 lessons.assertLessonWritable 을 주입해도 heartbeat 와 손들기가 돈다(감사 F1)', async () => {
    const { assertLessonWritable } = require('../lib/lessons');
    const fb = createFakeFb(), redis = createFakeRedis();
    await fb.set(`class_lessons/${LID}`, { rid: RID, status: 'live', closeAt: Date.now() + 3600000 });
    await fb.set(`class_rooms/${RID}/access/now`, { liveLid: LID, seats: { 2: { ver: 1, sid: 'sstudent0002x' } } });
    const app = express(); app.use('/api', createRouter({ fb, redis, auth: createFakeAuth({ fb }), lessonGuard: assertLessonWritable }));
    const srv = app.listen(0);
    const post = (path, body, rid = RID) => fetch(`http://127.0.0.1:${srv.address().port}/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Test-Student': `${rid}:2:sstudent0002x:1` }, body: JSON.stringify(body) });
    try {
        assert.strictEqual((await post(`/lessons/${LID}/heartbeat`, { page: 0 })).status, 200);
        assert.strictEqual((await post(`/lessons/${LID}/hand`, { up: true })).status, 200);
        assert.ok(await fb.get(`class_lessons/${LID}/people/2`));
        // 다른 반 학생은 실제 문지기에서도 막힌다(rid 가 넘어가는지)
        assert.strictEqual((await post(`/lessons/${LID}/heartbeat`, {}, 'rotherroomxxx')).status, 403);
        // 손으로 닫아 liveLid 가 비면 바로 막힌다
        await fb.update(`class_rooms/${RID}/access/now`, { liveLid: '' });
        assert.strictEqual((await post(`/lessons/${LID}/heartbeat`, {})).status, 409);
    } finally { srv.close(); }
});

test('주입한 lessonGuard 를 (fb, lid, rid, now) 모양으로 부른다', async () => {
    const fb = createFakeFb(), redis = createFakeRedis(); let called = 0;
    const lessonGuard = async (gfb, lid, rid, t) => { called++; assert.strictEqual(gfb, fb); assert.strictEqual(lid, LID); assert.strictEqual(rid, RID); assert.strictEqual(typeof t, 'number'); return { status: 'live' }; };
    const app = express(); app.use('/api', createRouter({ fb, redis, auth: createFakeAuth({ fb }), lessonGuard }));
    const srv = app.listen(0);
    try {
        const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/lessons/${LID}/heartbeat`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Test-Student': `${RID}:1:sx:1` }, body: '{}' });
        assert.strictEqual(r.status, 200); assert.strictEqual(called, 1);
    } finally { srv.close(); }
});

// ---- 화면 모듈(ES) ----
test('seatStates: 접속, 끊김, 나감, 안 들어옴과 살필 표시', async () => {
    const S = await import('../public/seats.js');
    const now = 1_000_000_000;
    const states = S.seatStates({
        seats: 5, now, teacherPage: 1,
        nicks: { 1: '토끼', 2: '<b>' },
        people: {
            1: { seenAt: now - 1000, page: 1, hidden: false },
            2: { seenAt: now - 1000, page: 2, hidden: true },
            3: { seenAt: now - 91000, page: 1 },
            4: { seenAt: 0, left: true }
        },
        hands: [{ no: 3, at: 20 }, { no: 1, at: 10 }]
    });
    assert.deepStrictEqual(states.map(s => s.conn), ['online', 'online', 'stale', 'left', 'never']);
    assert.deepStrictEqual(states[0].alerts, ['손 1']);
    assert.deepStrictEqual(states[1].alerts, ['다른 화면', '다른 쪽']);
    assert.deepStrictEqual(states[2].alerts, ['손 2']);   // 끊긴 학생은 이탈과 쪽은 보지 않지만 손은 보인다
    const sum = S.seatSummary(states);
    assert.strictEqual(sum.online, 2); assert.deepStrictEqual(sum.absent, [4, 5]); assert.strictEqual(sum.hands, 2);
    const html = S.seatsHtml(states);
    assert.ok(!html.includes('<b>')); assert.ok(html.includes('&lt;b&gt;'));
    assert.ok(html.includes('seat--stale') && html.includes('seat--left') && html.includes('seat-dot'));
    // 좌석표 모양은 style.css 가 맡는다(T1-B): 붉은 점은 --alert(#E5484D) 하나, 그림자 없음
    assert.strictEqual(S.SEATS_CSS, '');
    const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'style.css'), 'utf8');
    assert.ok(/--alert:\s*#E5484D/i.test(css)); assert.ok(/\.seat-dot\s*\{[^}]*var\(--alert\)/.test(css));
    assert.ok(!/box-shadow:\s*(?!none)[^;]+;/.test(css));
});

test('startHeartbeat: 60초 주기, 5초 묶음, 분당 6번 안, 나가기는 beacon', async () => {
    const S = await import('../public/seats.js');
    let t = 0; const timers = []; const sent = []; const beacons = [];
    const setT = (fn, ms) => { const h = { at: t + ms, fn, on: true }; timers.push(h); return h; };
    const clearT = h => { if (h) h.on = false; };
    const listeners = {};
    const doc = { visibilityState: 'visible', addEventListener: (e, f) => { listeners[e] = f; }, removeEventListener() {} };
    const win = { addEventListener: (e, f) => { listeners[e] = f; }, removeEventListener() {} };
    const nav = { sendBeacon: (url, blob) => { beacons.push(url); return true; } };
    const advance = async ms => {
        const end = t + ms;
        for (;;) {
            const due = timers.filter(h => h.on && h.at <= end).sort((a, b) => a.at - b.at)[0];
            if (!due) break;
            t = due.at; due.on = false; await due.fn(); if (due.every) { due.on = true; due.at = t + due.every; }
        }
        t = end;
    };
    const setI = (fn, ms) => { const h = setT(fn, ms); h.every = ms; return h; };
    const hb = S.startHeartbeat({ send: async b => { sent.push({ t, ...b }); }, beaconUrl: '/hb', pass: 'P', getPage: () => 0,
        doc, win, nav, setT, clearT, setI, clearI: clearT, now: () => t });
    await advance(0);
    assert.strictEqual(sent.length, 1);
    // 1분 안에 이탈과 복귀를 마구 해도 5초 묶음 + 최소 간격으로 몇 번만
    for (let i = 0; i < 20; i++) { doc.visibilityState = i % 2 ? 'visible' : 'hidden'; listeners.visibilitychange(); await advance(500); }
    await advance(60000 - t);
    const inFirstMinute = sent.filter(s => s.t < 60000).length;
    assert.ok(inFirstMinute <= 6, `첫 1분 ${inFirstMinute}번`);
    // 2분 뒤에도 주기적으로 보낸다
    await advance(120000);
    assert.ok(sent.filter(s => s.t >= 60000).length >= 2);
    listeners.pagehide();
    assert.deepStrictEqual(beacons, ['/hb']);
    hb.stop();
});

// ---- C-T02-3: 좌석 상태와 대비 회귀(T02 검토: style.css 262행 opacity .55 가 T1-C 의 대비 개선을 덮었다) ----
// style.css 는 B 줄 몫이다. 이 시험은 기준만 정한다: 끊김은 투명도 없이 모양(굵은 점선)과 옅은 바탕으로,
// 상태 글(끊김, 나감)과 나감과 안 들어옴 칸 글자는 바탕과 대비 4.5:1 이상(WCAG AA, 작은 글자).
const cssPath = require('node:path').join(__dirname, '..', 'public', 'style.css');
function readCss() { return require('node:fs').readFileSync(cssPath, 'utf8'); }
function tokens(css) {
    const t = {}; for (const m of css.matchAll(/--([a-z0-9-]+):\s*([^;]+);/gi)) if (!(m[1] in t)) t[m[1]] = m[2].trim(); return t;
}
function rule(css, sel) {
    // 셀렉터 목록에 sel 이 들어 있는 모든 규칙 본문을 합친다(@media 안 규칙 제외: 기본 화면 기준)
    const top = css.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
    const out = [];
    for (const m of top.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const sels = m[1].split(',').map(s => s.trim());
        if (sels.includes(sel)) out.push(m[2]);
    }
    return out.join(';');
}
function prop(body, name) { const m = [...body.matchAll(new RegExp('(?:^|;|\\s)' + name + '\\s*:\\s*([^;]+)', 'g'))]; return m.length ? m[m.length - 1][1].trim() : null; }
function color(v, t, depth = 0) {
    if (!v || depth > 5) return null;
    const vm = /^var\(--([a-z0-9-]+)\)/i.exec(v); if (vm) return color(t[vm[1]], t, depth + 1);
    const h = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v.trim()); if (!h) return null;
    let s = h[1]; if (s.length === 3) s = s.split('').map(c => c + c).join('');
    return [0, 2, 4].map(i => parseInt(s.slice(i, i + 2), 16));
}
function lum([r, g, b]) { const f = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); }
function contrast(a, b) { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
function seatBg(css, t, sel) { return color(prop(rule(css, sel), 'background') || prop(rule(css, sel), 'background-color') || prop(rule(css, '.seat'), 'background') || prop(rule(css, '.seat'), 'background-color') || '#ffffff', t) || [255, 255, 255]; }

test('좌석 끊김: 투명도로 흐리게 하지 않고 굵은 점선으로(T1-C 대비 개선 보존)', () => {
    const css = readCss(); const b = rule(css, '.seat--stale');
    assert.ok(b, '.seat--stale 규칙이 있어야 한다');
    const op = prop(b, 'opacity');
    assert.ok(op === null || Number(op) >= 1, `끊김 칸에 opacity ${op} — 글자 대비가 떨어진다. 모양(점선)과 옅은 바탕으로 나타낸다`);
    assert.ok(/dashed/.test(b), '끊김은 점선 테두리로 모양 구분');
});

test('좌석 상태 글과 나감, 안 들어옴 칸 글자는 바탕과 대비 4.5:1 이상', () => {
    const css = readCss(); const t = tokens(css);
    const cases = [
        ['.seat-state', '.seat'],            // 끊김, 나감 글(작은 글씨)
        ['.seat--left', '.seat--left'],      // 나감 칸 글자
        ['.seat--never', '.seat--never']     // 안 들어옴 칸 글자
    ];
    for (const [fgSel, bgSel] of cases) {
        const fg = color(prop(rule(css, fgSel), 'color'), t);
        assert.ok(fg, `${fgSel} 글자색을 읽을 수 없다`);
        const bg = fgSel === '.seat-state' ? [255, 255, 255] : seatBg(css, t, bgSel);
        const c = contrast(fg, bg);
        // 끊김 칸 안의 상태 글은 끊김 바탕 위에도 놓인다
        const staleBg = fgSel === '.seat-state' ? seatBg(css, t, '.seat--stale') : null;
        const c2 = staleBg ? contrast(fg, staleBg) : Infinity;
        assert.ok(c >= 4.5 && c2 >= 4.5, `${fgSel} 대비 ${c.toFixed(2)}${staleBg ? `, 끊김 바탕 위 ${c2.toFixed(2)}` : ''} — 4.5 이상이어야 한다`);
    }
});

test('좌석 html: 끊김과 나감은 글로도 나타나고(색 없이 상태 구분), 칸마다 읽을 이름이 있다', async () => {
    const S = await import('../public/seats.js');
    const now = 1_000_000;
    const states = S.seatStates({ now, seats: 3, nicks: { 1: '가', 2: '나', 3: '다' }, teacherPage: 1,
        people: { 1: { seenAt: now - 91000, page: 1 }, 2: { seenAt: 0, left: true } }, hands: [] });
    const html = S.seatsHtml(states);
    assert.ok(/seat--stale[\s\S]*?<span class="seat-state"[^>]*>끊김<\/span>/.test(html), '끊김 칸에 "끊김" 글');
    assert.ok(/seat--left[\s\S]*?<span class="seat-state"[^>]*>나감<\/span>/.test(html), '나감 칸에 "나감" 글');
    const labels = [...html.matchAll(/aria-label="([^"]+)"/g)].map(m => m[1]);
    assert.ok(labels.some(l => l.includes('잠시 끊김')) && labels.some(l => l.includes('나감')) && labels.some(l => l.includes('안 들어옴')), '화면 읽기용 상태 이름');
});
