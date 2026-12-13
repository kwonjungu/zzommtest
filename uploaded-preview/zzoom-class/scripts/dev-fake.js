'use strict';
// 로컬 화면 점검용 서버: 가짜 Firestore, 가짜 Redis, 가짜 구글 검증기를 넣어 실제 라우터(lib/*)를 그대로 붙인다.
// 사용: node scripts/dev-fake.js [포트, 기본 3310]
//   교사: Authorization: Bearer fake-google:<uid>  (화면의 구글 로그인은 실제 Firebase 라 이 서버로는 못 함. API 는 curl 로)
//   시작할 때 교사 t1 의 동의와 반 하나(학생 3명)를 만들어 학생 코드를 콘솔에 찍는다.
// 한계: 화면의 Firestore 구독(판서, 좌석표, 수업 문서)과 맞춤 토큰 로그인은 실제 Firebase 가 있어야 동작한다.
//       가짜 토큰('fake.…')은 signInWithCustomToken 이 거절하므로 학생 입장 뒤 화면은 실시간 연결 오류를 보인다.
const path = require('node:path');
const express = require('express');
const { createFakeFb } = require('../tests/fakes/fake-fb');
const { createFakeRedis } = require('../tests/fakes/fake-redis');
const { createAuth } = require('../lib/auth');
const lessons = require('../lib/lessons');

process.env.CLASS_CODE_SECRET = process.env.CLASS_CODE_SECRET || 'dev-fake-secret';
const fb = createFakeFb(), redis = createFakeRedis();
const google = {
    async verify(tok) {
        const m = /^fake-google:([A-Za-z0-9_-]{1,40})$/.exec(String(tok));
        if (!m) throw Object.assign(new Error('가짜 구글 토큰이 아닙니다.'), { status: 401, code: 'id_token_invalid' });
        return { uid: m[1], name: '시험 교사' };
    }
};
const deps = { fb, redis, google, now: Date.now, env: process.env };
deps.auth = createAuth(deps);
deps.lessonGuard = lessons.assertLessonWritable;

const app = express();
app.set('trust proxy', true);
app.get('/api/health', (req, res) => res.json({ ok: true, app: 'zzoom-class', region: 'dev-fake' }));
// 화면이 Firebase 를 초기화할 수 있게 모양만 맞춘 설정(실제 프로젝트가 아님)
app.get('/api/config', (req, res) => res.json({ apiKey: 'dev-fake-key', authDomain: 'localhost', projectId: 'dev-fake', appId: '1:0:web:0', storageBucket: '', messagingSenderId: '0' }));
for (const m of ['../lib/rooms', '../lib/lessons', '../lib/strokes', '../lib/people']) app.use('/api', require(m).createRouter(deps));
app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

const port = Number(process.argv[2]) || 3310;
app.listen(port, async () => {
    console.log(`dev-fake http://localhost:${port}`);
    const base = `http://127.0.0.1:${port}/api`, H = { 'Content-Type': 'application/json', Authorization: 'Bearer fake-google:t1' };
    try {
        await fetch(`${base}/teacher/consent`, { method: 'POST', headers: H, body: JSON.stringify({ ver: 1, agree: true, name: '시험 교사' }) });
        const r = await (await fetch(`${base}/rooms`, { method: 'POST', headers: H, body: JSON.stringify({ name: '시험 반', seats: 3 }) })).json();
        console.log('seed room', r.room?.rid, 'codes', (r.codes || []).map(c => `${c.no}:${c.code}`).join(' '));
    } catch (e) { console.log('seed failed', e.message); }
});
