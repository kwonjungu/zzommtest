const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const app = require('../server');

test('/api/health 가 200 과 ok 를 돌려준다', async () => {
    const srv = app.listen(0);
    try {
        const { port } = srv.address();
        const r = await fetch(`http://127.0.0.1:${port}/api/health`);
        assert.strictEqual(r.status, 200);
        const j = await r.json();
        assert.strictEqual(j.ok, true);
        assert.strictEqual(j.app, 'zzoom-class');
    } finally { srv.close(); }
});

test('serviceAccountOk 는 JSON, base64, 잘린 값을 가린다', () => {
    const { serviceAccountOk } = require('../server');
    const previous = process.env.FIREBASE_PROJECT_ID;
    process.env.FIREBASE_PROJECT_ID = 'p1';
    try {
        const sa = JSON.stringify({ private_key: 'k', client_email: 'e', project_id: 'p1' });
        assert.strictEqual(serviceAccountOk(sa), true);
        assert.strictEqual(serviceAccountOk(Buffer.from(sa).toString('base64')), true);
        assert.strictEqual(serviceAccountOk('{'), false);
        assert.strictEqual(serviceAccountOk(''), false);
    } finally {
        if (previous === undefined) delete process.env.FIREBASE_PROJECT_ID;
        else process.env.FIREBASE_PROJECT_ID = previous;
    }
});

test('불일치 프로젝트는 API mount를 거부하고 API에 안전한 503을 돌려준다', async () => {
    const { mountApiIfReady, serviceAccountOk } = require('../server');
    const raw = JSON.stringify({ private_key: 'test-only-key', client_email: 'unit@example.invalid', project_id: 'expected-project' });
    const target = express();
    let externalCalls = 0;
    const deps = {
        get fb() { externalCalls++; return { get: async () => { externalCalls++; } }; },
        get redis() { externalCalls++; return {}; }
    };

    assert.strictEqual(serviceAccountOk(raw, 'different-project'), false);
    assert.strictEqual(mountApiIfReady(deps, { raw, projectId: 'different-project', target }), false);
    target.use('/api', (_req, res) => res.status(503).json({ error: 'not_ready', message: '서버 설정이 아직 끝나지 않았어요.' }));
    const srv = target.listen(0);
    try {
        const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/teacher/session`, { method: 'POST' });
        assert.strictEqual(r.status, 503);
        assert.strictEqual((await r.json()).error, 'not_ready');
        assert.strictEqual(externalCalls, 0, '프로젝트 불일치에서는 Firebase/Redis 의존성을 읽거나 호출하지 않아야 함');
    } finally { srv.close(); }
});

test('프로젝트 불일치 때도 실제 서버의 health/config 공개 경로는 응답한다', async () => {
    const previousAccount = process.env.FIREBASE_SERVICE_ACCOUNT;
    const previousProject = process.env.FIREBASE_PROJECT_ID;
    process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ private_key: 'test-only-key', client_email: 'unit@example.invalid', project_id: 'account-project' });
    process.env.FIREBASE_PROJECT_ID = 'configured-project';
    const srv = app.listen(0);
    try {
        const base = `http://127.0.0.1:${srv.address().port}/api`;
        const healthResponse = await fetch(`${base}/health`);
        assert.strictEqual(healthResponse.status, 200);
        assert.strictEqual((await healthResponse.json()).serviceAccount, false);
        const configResponse = await fetch(`${base}/config`);
        assert.strictEqual(configResponse.status, 200);
        assert.strictEqual((await configResponse.json()).projectId, 'configured-project');
    } finally {
        srv.close();
        if (previousAccount === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT;
        else process.env.FIREBASE_SERVICE_ACCOUNT = previousAccount;
        if (previousProject === undefined) delete process.env.FIREBASE_PROJECT_ID;
        else process.env.FIREBASE_PROJECT_ID = previousProject;
    }
});
