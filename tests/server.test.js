'use strict';
// 통합 시험(감사 F1, F11): server.js 의 mountApi 로 네 라우터를 실제와 같은 순서와 같은 deps 로 조립한다.
// 실제 auth(lib/auth.js)와 실제 lessonGuard(lessons.assertLessonWritable)를 쓰고, 구글 검증과 저장소만 가짜다.
// 교사 동의, 반 만들기, 학생 코드 입장, 수업 열기, heartbeat, 손들기, 판서, 퇴장, 닫기까지 끝까지 돈다.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { createFakeFb } = require('./fakes/fake-fb');
const { createFakeRedis } = require('./fakes/fake-redis');
const { createAuth } = require('../lib/auth');
const lessons = require('../lib/lessons');
const { CONSENT_VER } = require('../lib/rooms');
const server = require('../server');

function setup() {
    let t = Date.UTC(2026, 11, 14, 0, 0, 0);
    const now = () => t;
    const fb = createFakeFb({ now }), redis = createFakeRedis({ now });
    const google = { verify: async tok => { if (!tok.startsWith('u')) throw Object.assign(new Error('x'), { status: 401, code: 'id_token_invalid' }); return { uid: tok, name: '' }; } };
    const deps = { fb, redis, now, env: { CLASS_CODE_SECRET: 'test-secret' }, google };
    deps.auth = createAuth(deps);
    deps.lessonGuard = lessons.assertLessonWritable;   // server.js 와 같은 주입
    const app = express();
    app.set('trust proxy', true);
    server.mountApi(deps, app);
    // 일부러 ClassError 가 아닌 오류를 던지는 길(공통 처리기 확인용)
    app.get('/api/__boom', (req, res, next) => next(Object.assign(new Error('Google API POST 409 projects/x/databases/zzoom secret'), { status: 503, code: 'gcp_error' })));
    app.use('/api', server.errorHandler);
    const srv = app.listen(0);
    const base = `http://127.0.0.1:${srv.address().port}/api`;
    async function call(method, path, { body, teacher, pass } = {}) {
        const headers = { 'Content-Type': 'application/json', 'X-Forwarded-For': '9.9.9.9', 'X-Device-Id': 'dev-1' };
        if (teacher) headers.Authorization = 'Bearer ' + teacher;
        if (pass) headers['X-Class-Pass'] = pass;
        const r = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
        return { status: r.status, body: await r.json().catch(() => ({})) };
    }
    return { fb, redis, call, base, close: () => srv.close(), tick: ms => { t += ms; } };
}

test('끝까지: 동의, 반, 입장, 수업 열기, heartbeat, 손들기, 판서, 퇴장, 닫기', async () => {
    const s = setup();
    try {
        let r = await s.call('POST', '/teacher/consent', { teacher: 'u1', body: { ver: CONSENT_VER, agree: true, name: '선생님' } });
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        r = await s.call('POST', '/rooms', { teacher: 'u1', body: { name: '4-2', seats: 3 } });
        assert.strictEqual(r.status, 201, JSON.stringify(r.body));
        const rid = r.body.room.rid, codes = r.body.codes;

        // 수업 열기(쪽은 1부터)
        r = await s.call('POST', `/rooms/${rid}/lessons`, { teacher: 'u1', body: {} });
        assert.strictEqual(r.status, 201, JSON.stringify(r.body));
        const lid = r.body.lid;
        assert.strictEqual(r.body.lesson.page, 1);

        // 학생 둘 입장
        const join = async (i, nick) => {
            const j = await s.call('POST', '/join', { body: { code: codes[i].code, nick } });
            assert.strictEqual(j.status, 200, JSON.stringify(j.body));
            return j.body;
        };
        const a = await join(0, '하나'), b = await join(1, '두리');
        assert.ok(a.lesson, '진행 수업이 있으면 수업 토큰도 함께 받는다');

        // heartbeat 와 손들기(감사 F1: 실제 lessonGuard 로 404 가 나면 안 된다)
        r = await s.call('POST', `/lessons/${lid}/heartbeat`, { pass: a.pass, body: { page: 1, hidden: false } });
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.ok(s.fb.docs.get(`class_lessons/${lid}/people/${a.no}`));
        r = await s.call('POST', `/lessons/${lid}/hand`, { pass: a.pass, body: { up: true } });
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        // sendBeacon 모양(본문 pass)
        r = await s.call('POST', `/lessons/${lid}/heartbeat`, { body: { pass: b.pass, leaving: true } });
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));

        // 판서: 교사와 학생
        const pen = { page: 1, epoch: 0, tool: 'pen', color: '#1d1d1f', w: 0.004, pts: [0.1, 0.1, 0.5, 0.2, 0.2, 0.5] };
        r = await s.call('POST', `/lessons/${lid}/strokes`, { teacher: 'u1', body: { strokes: [pen] } });
        assert.strictEqual(r.status, 201, JSON.stringify(r.body));
        r = await s.call('POST', `/lessons/${lid}/strokes`, { pass: a.pass, body: { strokes: [pen] } });
        assert.strictEqual(r.status, 201, JSON.stringify(r.body));

        // 퇴장: 그 학생의 쓰기는 바로 막히고, 다른 학생은 그대로
        r = await s.call('POST', `/rooms/${rid}/seats/${a.no}/kick`, { teacher: 'u1' });
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        r = await s.call('POST', `/lessons/${lid}/heartbeat`, { pass: a.pass, body: {} });
        assert.ok(r.status === 401 || r.status === 403, '퇴장 뒤 쓰기 거절: ' + r.status);
        r = await s.call('POST', `/lessons/${lid}/hand`, { pass: b.pass, body: { up: true } });
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));

        // 닫기: 모든 학생 쓰기가 바로 막히고, 교사는 돌아보기 토큰을 받는다
        r = await s.call('POST', `/lessons/${lid}/close`, { teacher: 'u1' });
        assert.strictEqual(r.status, 200);
        r = await s.call('POST', `/lessons/${lid}/heartbeat`, { pass: b.pass, body: {} });
        assert.strictEqual(r.status, 409); assert.strictEqual(r.body.error, 'lesson_closed');
        r = await s.call('POST', `/lessons/${lid}/strokes`, { pass: b.pass, body: { strokes: [pen] } });
        assert.strictEqual(r.status, 409);
        r = await s.call('POST', `/lessons/${lid}/teacher-token`, { teacher: 'u1' });
        assert.strictEqual(r.status, 200); assert.strictEqual(r.body.review, true);
    } finally { s.close(); }
});

test('3시간 자동 닫기: 정리 작업 없이 다음 쓰기에서 닫힌다', async () => {
    const s = setup();
    try {
        await s.call('POST', '/teacher/consent', { teacher: 'u1', body: { ver: CONSENT_VER, agree: true, name: '선생님' } });
        const room = (await s.call('POST', '/rooms', { teacher: 'u1', body: { name: '4-2', seats: 2 } })).body;
        const lid = (await s.call('POST', `/rooms/${room.room.rid}/lessons`, { teacher: 'u1' })).body.lid;
        const st = (await s.call('POST', '/join', { body: { code: room.codes[0].code, nick: '하나' } })).body;
        s.tick(lessons.AUTO_CLOSE_MS);
        const r = await s.call('POST', `/lessons/${lid}/heartbeat`, { pass: st.pass, body: {} });
        assert.strictEqual(r.status, 409); assert.strictEqual(r.body.error, 'lesson_closed');
        assert.strictEqual(s.fb.docs.get(`class_lessons/${lid}`).status, 'ended');
        assert.strictEqual(s.fb.docs.get(`class_rooms/${room.room.rid}/access/now`).liveLid, '');
    } finally { s.close(); }
});

test('공통 오류 처리기: 우리 오류가 아니면 원문을 내보내지 않고 503 일반 문구(감사 F11)', async () => {
    const s = setup();
    try {
        const r = await s.call('GET', '/__boom');
        assert.strictEqual(r.status, 503);
        assert.strictEqual(r.body.error, 'unavailable');
        assert.ok(!JSON.stringify(r.body).includes('projects/'), '내부 주소가 새면 안 된다');
    } finally { s.close(); }
});

test('잘못된 JSON 은 400 bad_json(원문 오류가 새지 않음)', async () => {
    const s = setup();
    try {
        const r = await fetch(`${s.base}/lessons/labcdefghijkl/state`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer u1' }, body: '{nope' });
        assert.strictEqual(r.status, 400);
        assert.strictEqual((await r.json()).error, 'bad_json');
    } finally { s.close(); }
});

test('Vercel 묶음: 서버 코드는 require 를 글자 그대로만 쓰고 public/ 의 ES 모듈을 부르지 않으며, lib/shapes.js 사본이 원본과 같다', () => {
    const fs = require('node:fs'), path = require('node:path'), root = path.join(__dirname, '..');
    const files = ['server.js', ...fs.readdirSync(path.join(root, 'lib')).filter(f => f.endsWith('.js')).map(f => 'lib/' + f), ...fs.readdirSync(path.join(root, 'lib/shared')).map(f => 'lib/shared/' + f)];
    for (const f of files) {
        const code = fs.readFileSync(path.join(root, f), 'utf8').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
        assert.doesNotMatch(code, /\brequire\((?!['"])/, f + ': 변수로 부른 require');
        assert.doesNotMatch(code, /\brequire\(['"][./]*public\//, f + ': public 모듈 require');
    }
    assert.strictEqual(fs.readFileSync(path.join(root, 'lib/shapes.js'), 'utf8').replace(/\r\n/g, '\n'), require('../scripts/build-shapes').build());
});

test('감사2 E: 기능을 켜면 퀴즈와 게임 경로가 붙고, 끄면 없다. /api/config 는 켠 기능만 알린다', async () => {
    const express = require('express'), { mountApi } = require('../server');
    const { createFakeFb } = require('./fakes/fake-fb'), { createFakeRedis } = require('./fakes/fake-redis'), { createFakeAuth } = require('./fakes/fake-auth');
    const paths = on => {
        const old = process.env.CLASS_FEATURES; process.env.CLASS_FEATURES = on;
        try {
            const fb = createFakeFb(), app = mountApi({ fb, redis: createFakeRedis(), auth: createFakeAuth({ fb }), now: Date.now, env: process.env, lessonGuard: async () => ({}) }, express());
            const out = [];
            for (const l of app._router.stack) if (l.handle?.stack) for (const r of l.handle.stack) if (r.route) out.push(r.route.path);
            return out;
        } finally { if (old === undefined) delete process.env.CLASS_FEATURES; else process.env.CLASS_FEATURES = old; }
    };
    const off = paths(''), on = paths('quiz');
    assert.ok(!off.some(p => /games?|quizzes/.test(p)));
    assert.ok(on.some(p => /quizzes/.test(p)) && on.some(p => /game/.test(p)));
});

// ---- L17 화면 CSP ----
const CSP_KEY = 'Content-Security-Policy-Report-Only';
const vercelCfg = () => JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'vercel.json'), 'utf8'));
const cspParts = csp => Object.fromEntries(csp.split(';').map(x => x.trim()).filter(Boolean).map(x => { const [k, ...v] = x.split(/\s+/); return [k, v]; }));

test('L17: 정적 파일은 CDN 이 내주므로 vercel.json 이 화면에 CSP 를 붙이고, 함수가 내주는 화면도 같은 값이다', async () => {
    const v = vercelCfg();
    assert.ok(!('rewrites' in v) && !('routes' in v), 'rewrites 나 routes 를 넣으면 모든 /api 가 404 가 된 적이 있다');
    const rules = (v.headers || []).filter(h => h.headers.some(x => x.key === CSP_KEY));
    assert.strictEqual(rules.length, 1);
    const re = new RegExp('^' + rules[0].source + '$');
    for (const p of ['/', '/index.html', '/app.js', '/help/student.html', '/games/astray/index.html', '/apidoc.html']) assert.match(p, re, p);
    for (const p of ['/api/health', '/api/lessons/x/pages/1']) assert.doesNotMatch(p, re, p);
    const csp = rules[0].headers.find(x => x.key === CSP_KEY).value;
    // 실제 로그인과 구독으로 확인하기 전에는 막는 머리를 켜지 않는다(docs/loop/L17-c.md)
    assert.ok(!v.headers.some(h => h.headers.some(x => x.key.toLowerCase() === 'content-security-policy')));

    const srv = server.listen(0);
    try {
        const base = `http://127.0.0.1:${srv.address().port}`;
        for (const p of ['/', '/index.html', '/app.js', '/help/student.html']) {
            const r = await fetch(base + p); await r.arrayBuffer();
            assert.strictEqual(r.status, 200, p);
            assert.strictEqual(r.headers.get(CSP_KEY), csp, p + ': server.js 와 vercel.json 값이 다르다');
            assert.strictEqual(r.headers.get('Content-Security-Policy'), null);
        }
        const api = await fetch(base + '/api/health');
        assert.strictEqual(api.headers.get(CSP_KEY), null, 'API 응답에는 붙이지 않는다');
    } finally { srv.close(); }
});

test('L17: CSP 는 화면이 쓰는 외부 주소를 모두 허용하고, 아무 데나 열거나 인라인 스크립트를 허용하지 않는다', () => {
    const fs = require('node:fs'), path = require('node:path'), pub = path.join(__dirname, '..', 'public');
    const p = cspParts(server.PAGE_CSP);
    const all = Object.values(p).flat();
    for (const bad of ['*', 'https:', 'http:', "'unsafe-eval'"]) assert.ok(!all.includes(bad), bad);
    assert.ok(!p['script-src'].includes("'unsafe-inline'"), '인라인 스크립트 허용은 CSP 를 무의미하게 한다');
    assert.deepStrictEqual(p['object-src'], ["'none'"]); assert.deepStrictEqual(p['default-src'], ["'self'"]);
    // Firebase SDK(public/api.js)와 SDK 가 스스로 부르는 주소
    for (const x of ['https://www.gstatic.com', 'https://apis.google.com', 'blob:', "'wasm-unsafe-eval'"]) assert.ok(p['script-src'].includes(x), 'script ' + x);
    for (const x of ['https://firestore.googleapis.com', 'https://identitytoolkit.googleapis.com', 'https://securetoken.googleapis.com', 'blob:']) assert.ok(p['connect-src'].includes(x), 'connect ' + x);
    assert.ok(p['frame-src'].includes('https://*.firebaseapp.com'), '구글 로그인 창이 쓰는 숨은 틀');
    assert.ok(p['worker-src'].includes('blob:'), 'pdf.js 작업자');
    // 새 외부 주소를 화면 코드에 더하면 여기서 걸린다(vendor 와 미니 게임은 제 CSP 나 고정 사본이라 뺀다)
    const NOT_LOADED = new Set(['www.w3.org']);   // SVG 이름표(내려받지 않음)
    const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? (['vendor', 'games'].includes(e.name) ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]);
    const hosts = new Map();
    for (const f of walk(pub).filter(f => /\.(m?js|html|css)$/.test(f)))
        for (const m of fs.readFileSync(f, 'utf8').matchAll(/\b(?:https?|wss?):\/\/([a-z0-9.-]+)/gi)) if (!NOT_LOADED.has(m[1])) hosts.set(m[1], path.relative(pub, f));
    assert.ok(hosts.size >= 3, '찾은 주소가 너무 적다(찾기가 고장)');
    for (const [h, f] of hosts) assert.ok(all.includes('https://' + h), `${f} 가 쓰는 ${h} 가 CSP 에 없다`);
});
