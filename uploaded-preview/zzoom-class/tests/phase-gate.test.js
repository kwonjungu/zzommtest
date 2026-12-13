'use strict';
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const server = require('../server');
const { createFakeFb } = require('./fakes/fake-fb');
const { createFakeRedis } = require('./fakes/fake-redis');
const { createAuth } = require('../lib/auth');
const lessons = require('../lib/lessons');
const { CONSENT_VER } = require('../lib/auth');

function setup() {
    const fb = createFakeFb(), redis = createFakeRedis();
    const google = { verify: async token => ({ uid: token, name: '' }) };
    const deps = { fb, redis, now: Date.now, env: { CLASS_CODE_SECRET: 'phase-test-secret' }, google, phase: server.classPhase };
    deps.auth = createAuth(deps);
    deps.lessonGuard = lessons.assertLessonWritable;
    const app = express();
    app.use('/api', server.phaseGate);
    server.mountApi(deps, app);
    const srv = app.listen(0);
    const base = `http://127.0.0.1:${srv.address().port}/api`;
    async function call(method, path, body, teacher = 'teacher-1') {
        const r = await fetch(base + path, {
            method,
            headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${teacher}` },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { status: r.status, body: await r.json().catch(() => ({})) };
    }
    return { fb, call, close: () => srv.close() };
}

test('phase 0 permits only teacher session, consent, and withdrawal routes', async () => {
    const oldPhase = process.env.CLASS_PHASE;
    process.env.CLASS_PHASE = '0';
    const s = setup();
    try {
        let r = await s.call('POST', '/teacher/session', {});
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));

        r = await s.call('POST', '/teacher/consent', { ver: CONSENT_VER, agree: true, name: '화면 이름' });
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));

        for (const [method, path] of [
            ['GET', '/rooms'], ['POST', '/rooms'], ['POST', '/join'], ['POST', '/refresh'],
            ['POST', '/rooms/rabcdefghijkl/lessons'], ['POST', '/lessons/labcdefghijkl/state'],
            ['POST', '/lessons/labcdefghijkl/strokes'], ['POST', '/lessons/labcdefghijkl/heartbeat'],
            ['POST', '/lessons/labcdefghijkl/hand'], ['POST', '/rooms/rabcdefghijkl/tasks'],
            ['POST', '/lessons/labcdefghijkl/polls'], ['POST', '/rooms/rabcdefghijkl/quizzes'],
            ['POST', '/rooms/rabcdefghijkl/quiz/generate'], ['POST', '/rooms/rabcdefghijkl/notices'],
            ['POST', '/lessons/labcdefghijkl/chat'], ['POST', '/rooms/rabcdefghijkl/dm/1']
        ]) {
            r = await s.call(method, path, method === 'GET' ? undefined : {});
            assert.strictEqual(r.status, 423, `${method} ${path}: ${JSON.stringify(r.body)}`);
            assert.strictEqual(r.body.error, 'phase_locked');
        }
        assert.strictEqual(s.fb.docs.size, 1, '허용된 동의 기록 외에 반·수업 데이터가 생기지 않아야 함');

        r = await s.call('DELETE', '/teacher');
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    } finally {
        s.close();
        if (oldPhase === undefined) delete process.env.CLASS_PHASE;
        else process.env.CLASS_PHASE = oldPhase;
    }
});

test('단계 상향은 CLASS_PHASE 로만 열리고 phase 0에서는 반 생성만 닫힌다', async () => {
    const oldPhase = process.env.CLASS_PHASE;
    process.env.CLASS_PHASE = '0';
    const s = setup();
    try {
        let r = await s.call('POST', '/teacher/consent', { ver: CONSENT_VER, agree: true, name: '화면 이름' });
        assert.strictEqual(r.status, 200);
        process.env.CLASS_PHASE = '1';
        r = await s.call('POST', '/rooms', { name: '체험 반', seats: 1 });
        assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    } finally {
        s.close();
        if (oldPhase === undefined) delete process.env.CLASS_PHASE;
        else process.env.CLASS_PHASE = oldPhase;
    }
});

test('phase 0 consented teacher session updates lastLoginAt but omits legacy room/access data', async () => {
    const oldPhase = process.env.CLASS_PHASE;
    process.env.CLASS_PHASE = '0';
    const s = setup();
    const teacherPath = 'class_teachers/teacher-1';
    const roomPath = 'class_rooms/rabcdefghijkl';
    const accessPath = `${roomPath}/access/now`;
    const existingLastLogin = 123456789;
    s.fb.docs.set(teacherPath, { consentVer: CONSENT_VER, name: '저장된 화면 이름', lastLoginAt: existingLastLogin });
    s.fb.docs.set(roomPath, { owner: 'teacher-1', name: '기존 반', seats: 1, createdAt: 1 });
    s.fb.docs.set(accessPath, { liveLid: 'labcdefghijkl', seats: { '1': { sid: 'sabcdefghijkl', ver: 1 } } });
    try {
        const callsBefore = s.fb.calls.n;
        const r = await s.call('POST', '/teacher/session', {});
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        assert.deepStrictEqual(r.body.rooms, []);
        assert.strictEqual(r.body.consented, true);
        assert.strictEqual(s.fb.calls.n - callsBefore, 2, 'teacher 조회와 lastLoginAt 갱신만 하고 반·접근 문서는 조회하지 않아야 함');
        assert.notStrictEqual(s.fb.docs.get(teacherPath).lastLoginAt, existingLastLogin, '동의한 교사의 접속 시각은 phase 0에서도 갱신해야 함');
        assert.deepStrictEqual(s.fb.docs.get(accessPath).seats, { '1': { sid: 'sabcdefghijkl', ver: 1 } });
    } finally {
        s.close();
        if (oldPhase === undefined) delete process.env.CLASS_PHASE;
        else process.env.CLASS_PHASE = oldPhase;
    }
});

test('단계별 허용목록은 각 기능군의 단계부터 허용하고 그 전 단계에서는 차단한다', async () => {
    const oldPhase = process.env.CLASS_PHASE;
    const matrix = [
        { phase: 1, allow: [['GET', '/rooms'], ['POST', '/rooms', {}], ['POST', '/join', {}], ['POST', '/rooms/rabcdefghijkl/lessons', {}], ['POST', '/lessons/labcdefghijkl/heartbeat', {}], ['POST', '/lessons/labcdefghijkl/hand', {}], ['POST', '/lessons/labcdefghijkl/strokes', {}]], block: [['POST', '/rooms/rabcdefghijkl/tasks', {}], ['POST', '/lessons/labcdefghijkl/polls', {}], ['POST', '/rooms/rabcdefghijkl/quizzes', {}], ['POST', '/rooms/rabcdefghijkl/quiz/generate', {}], ['POST', '/rooms/rabcdefghijkl/notices', {}]] },
        { phase: 2, allow: [['POST', '/rooms/rabcdefghijkl/tasks', {}], ['POST', '/lessons/labcdefghijkl/polls', {}]], block: [['POST', '/rooms/rabcdefghijkl/quizzes', {}], ['POST', '/rooms/rabcdefghijkl/quiz/generate', {}], ['POST', '/lessons/labcdefghijkl/chat', {}]] },
        { phase: 3, allow: [], block: [
            ...['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map(method => [method, '/rooms/rabcdefghijkl/quizzes', method === 'GET' || method === 'DELETE' ? undefined : {}]),
            ...['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map(method => [method, '/rooms/rabcdefghijkl/quiz/generate', method === 'GET' || method === 'DELETE' ? undefined : {}]),
            ['POST', '/rooms/rabcdefghijkl/notices', {}], ['POST', '/lessons/labcdefghijkl/chat', {}]
        ] },
        { phase: 4, allow: [], block: [
            ...['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map(method => [method, '/rooms/rabcdefghijkl/quizzes', method === 'GET' || method === 'DELETE' ? undefined : {}]),
            ...['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map(method => [method, '/rooms/rabcdefghijkl/quiz/generate', method === 'GET' || method === 'DELETE' ? undefined : {}]),
            ['POST', '/rooms/rabcdefghijkl/notices', {}], ['POST', '/lessons/labcdefghijkl/chat', {}],
            ['POST', '/rooms/rabcdefghijkl/dm/1', {}], ['GET', '/unregistered'], ['DELETE', '/lessons/labcdefghijkl/chat']
        ] }
    ];
    try {
        for (const item of matrix) {
            process.env.CLASS_PHASE = String(item.phase);
            const s = setup();
            try {
                for (const [method, path, body] of item.allow) {
                    const r = await s.call(method, path, body);
                    assert.notStrictEqual(r.status, 423, `phase ${item.phase} should allow ${method} ${path}`);
                }
                for (const [method, path, body] of item.block) {
                    const r = await s.call(method, path, body);
                    assert.strictEqual(r.status, 423, `phase ${item.phase} should block ${method} ${path}`);
                }
                const withdrawal = await s.call('DELETE', '/teacher');
                assert.notStrictEqual(withdrawal.status, 423, `phase ${item.phase} should keep teacher withdrawal available`);
                const consent = await s.call('POST', '/teacher/consent', { ver: CONSENT_VER, agree: true, name: '테스트 화면 이름' });
                assert.notStrictEqual(consent.status, 423, `phase ${item.phase} should keep teacher consent available`);
                const session = await s.call('POST', '/teacher/session', {});
                assert.notStrictEqual(session.status, 423, `phase ${item.phase} should allow teacher session`);
            } finally { s.close(); }
        }
    } finally {
        if (oldPhase === undefined) delete process.env.CLASS_PHASE;
        else process.env.CLASS_PHASE = oldPhase;
    }
});

test('phase 0에서 purge는 CRON_SECRET 없거나 틀리면 401, 맞으면 저장소 의존성 응답으로 진행한다', async () => {
    const oldPhase = process.env.CLASS_PHASE, oldEnabled = process.env.CLASS_ENABLED;
    process.env.CLASS_PHASE = '0';
    process.env.CLASS_ENABLED = '1';
    const app = express();
    // 운영 server.js처럼 보호된 관리 경로를 일반 phase gate 앞에 둔다.
    app.get('/api/maintenance/purge', server.createPurgeHandler({
        getDeps: () => null,
        env: { CRON_SECRET: 'isolated-test-secret' }
    }));
    app.use('/api', server.phaseGate);
    const srv = app.listen(0);
    try {
        const url = `http://127.0.0.1:${srv.address().port}/api/maintenance/purge`;
        const missing = await fetch(url);
        assert.strictEqual(missing.status, 401);
        const wrong = await fetch(url, { headers: { Authorization: 'Bearer wrong-secret' } });
        assert.strictEqual(wrong.status, 401);
        const correct = await fetch(url, { headers: { Authorization: 'Bearer isolated-test-secret' } });
        assert.strictEqual(correct.status, 503);
        assert.strictEqual((await correct.json()).error, 'not_ready');
        process.env.CLASS_ENABLED = '0';
        const disabled = await fetch(url, { headers: { Authorization: 'Bearer isolated-test-secret' } });
        assert.strictEqual(disabled.status, 503);
        assert.strictEqual((await disabled.json()).error, 'class_disabled');
    } finally {
        srv.close();
        if (oldPhase === undefined) delete process.env.CLASS_PHASE;
        else process.env.CLASS_PHASE = oldPhase;
        if (oldEnabled === undefined) delete process.env.CLASS_ENABLED;
        else process.env.CLASS_ENABLED = oldEnabled;
    }
});

test('app boot and teacher entry share runtimeConfig and issue one config request', async () => {
    const publicDir = path.join(__dirname, '..', 'public');
    const fetchCalls = [];
    const apiSource = fs.readFileSync(path.join(publicDir, 'api.js'), 'utf8')
        .replace(/import\(FB\('([^']+)'\)\)/g, "loadSdk('$1')")
        .replace(/^export /gm, '')
        + '\nglobalThis.__api = { runtimeConfig };';
    const context = vm.createContext({
        fetch: async (url, options) => {
            fetchCalls.push([url, options]);
            return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ phase: 1, consentVersion: CONSENT_VER }) };
        },
        loadSdk: async () => ({}),
        AbortController,
        setTimeout,
        clearTimeout,
        Math,
        encodeURIComponent
    });
    vm.runInContext(apiSource, context, { filename: 'public/api.js' });

    const appSource = fs.readFileSync(path.join(publicDir, 'app.js'), 'utf8')
        .replace("import { h, show, topRight } from './ui.js';", 'const { h, show, topRight } = ui;')
        .replace("import { loadPass, runtimeConfig } from './api.js';", 'const { loadPass, runtimeConfig } = api;')
        .replace("await import('./student.js')", 'await loadStudent()')
        .replace("await import('./teacher.js')", 'await loadTeacher()')
        .replace(/^export \{ go, home \};$/m, '')
        + '\nglobalThis.__app = { go, home };';
    let teacherStarted = false;
    const location = { hash: '#teacher', pathname: '/', search: '' };
    const ui = { h: (...args) => ({ args }), show() {}, topRight() {} };
    const appContext = vm.createContext({
        api: context.__api,
        ui,
        loadPass: () => null,
        loadStudent: async () => ({ startStudent() {} }),
        loadTeacher: async () => ({ startTeacher: async () => { teacherStarted = true; await context.__api.runtimeConfig(); } }),
        location,
        history: { replaceState(_state, _title, url) { if (String(url).includes('#')) location.hash = String(url).slice(String(url).indexOf('#')); } },
        console
    });
    vm.runInContext(appSource, appContext, { filename: 'public/app.js' });
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(teacherStarted, true);
    assert.strictEqual(fetchCalls.filter(([url]) => url === '/api/config').length, 1);
});

test('shared Firebase adapters no longer expose destructive Auth-user deletion', () => {
    const serviceAccount = { project_id: 'isolated-test-project', client_email: 'unit-test@example.invalid', private_key: 'unused-test-key' };
    const fb = require('../lib/shared/fb').createFbFromEnv({ FIREBASE_SERVICE_ACCOUNT: JSON.stringify(serviceAccount) });
    const gcp = require('../lib/shared/gcp').createGcp({ serviceAccount, fetchImpl: async () => { throw new Error('network must not be used'); } });
    assert.strictEqual('deleteAuthUser' in fb, false);
    assert.strictEqual('deleteAuthUser' in gcp, false);
});

test('/api/health 와 /api/config 은 phase 0 에서도 공개되고 안전한 기본 설정을 제공한다', async () => {
    const oldPhase = process.env.CLASS_PHASE;
    delete process.env.CLASS_PHASE;
    const srv = server.listen(0);
    try {
        const base = `http://127.0.0.1:${srv.address().port}/api`;
        const healthResponse = await fetch(`${base}/health`);
        const health = await healthResponse.json();
        assert.strictEqual(healthResponse.status, 200);
        assert.strictEqual(health.ok, true);
        assert.strictEqual(health.enabled, true);
        assert.strictEqual(health.phase, 0);

        const configResponse = await fetch(`${base}/config`);
        const config = await configResponse.json();
        assert.strictEqual(configResponse.status, 200);
        assert.strictEqual(config.phase, 0);
        assert.strictEqual(config.consentVersion, CONSENT_VER);
        assert.ok(!JSON.stringify(config).includes('private_key'));
    } finally {
        srv.close();
        if (oldPhase === undefined) delete process.env.CLASS_PHASE;
        else process.env.CLASS_PHASE = oldPhase;
    }
});
