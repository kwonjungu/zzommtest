// 쭘 수업 서버 — Vercel 서울(icn1) 단일 함수. 정적 파일은 CDN 이 public/ 에서 먼저 서빙한다.
'use strict';
const express = require('express');
const app = express();
// trust proxy 를 켜지 않는다: 요청자 IP 는 lib/rooms.js clientIp 가 Vercel 머리(x-real-ip)에서 직접 읽는다(감사 2차 N4)

// 서비스 계정 값이 읽히는지만 본다(값은 절대 내보내지 않는다). JSON 또는 base64 JSON — AIroom lib/zzoom/fb.js 와 같은 규칙.
function serviceAccountOk(raw = process.env.FIREBASE_SERVICE_ACCOUNT) {
    if (!raw) return false;
    try {
        const sa = JSON.parse(raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8'));
        return !!(sa.private_key && sa.client_email && sa.project_id === process.env.FIREBASE_PROJECT_ID);
    } catch { return false; }
}
const classEnabled = () => process.env.CLASS_ENABLED !== '0';   // 비상 스위치(설계서 9장)

app.get('/api/health', (req, res) => {
    res.set('Cache-Control', 'no-store').json({
        ok: true, app: 'zzoom-class', region: process.env.VERCEL_REGION || 'local',
        serviceAccount: serviceAccountOk(), enabled: classEnabled(), at: Date.now()
    });
});

// 화면이 쓸 Firebase 웹 설정(공개 값만)
app.get('/api/config', (req, res) => {
    const e = process.env;
    res.set('Cache-Control', 'public, max-age=300').json({
        apiKey: e.FIREBASE_API_KEY || '', authDomain: e.FIREBASE_AUTH_DOMAIN || '', projectId: e.FIREBASE_PROJECT_ID || '',
        appId: e.FIREBASE_APP_ID || '', storageBucket: e.FIREBASE_STORAGE_BUCKET || '', messagingSenderId: e.FIREBASE_MESSAGING_SENDER_ID || '',
        features: String(e.CLASS_FEATURES || '').split(',').map(x => x.trim()).filter(x => ['quiz', 'tasks'].includes(x))   // 화면이 메뉴를 숨기는 데만 쓴다
    });
});

app.use('/api', (req, res, next) => classEnabled() ? next()
    : res.status(503).json({ error: 'class_disabled', message: '쭘 수업을 잠시 쉬고 있어요.' }));

// 라우터 조립: 저장소가 없으면(서비스 계정이나 Redis 미설정) 503. target 을 받아 시험에서도 같은 조립을 쓴다
function mountApi(deps, target = app) {
    // 초기 앱(docs/MVP.md): 과제와 퀴즈는 CLASS_FEATURES 에 이름을 넣어야 켜진다(기본 꺼짐, 아스트라 T03 D-T03-6, C-T02-9)
    const features = new Set(String(process.env.CLASS_FEATURES || '').split(',').map(x => x.trim()).filter(Boolean));
    // require 는 반드시 글자 그대로 적는다: 변수로 부르면 Vercel 묶음에서 파일이 빠져 API 전체가 멈춘다(2026-12-12 실제로 겪음)
    const routers = [require('./lib/rooms'), require('./lib/lessons'), require('./lib/strokes'), require('./lib/people'),
        require('./lib/polls'), require('./lib/plan'), require('./lib/materials'), require('./lib/prep')];
    if (features.has('tasks')) routers.push(require('./lib/tasks'));
    if (features.has('quiz')) routers.push(require('./lib/quiz'), require('./lib/quiz-gen'), require('./lib/quiz-agent'), require('./lib/quiz-ocr'), require('./lib/game'));   // 퀴즈 게임도 퀴즈와 함께 켠다
    for (const r of routers) target.use('/api', r.createRouter(deps));
    return target;
}

// 공통 오류 처리기(감사 F11): 각 라우터는 자기 ClassError 만 답하고 그 밖의 오류는 여기로 넘긴다.
// ClassError 는 status 와 code 그대로, 그 밖은 원문(내부 주소, Google API 문구)을 내보내지 않고 일반 문구로.
function errorHandler(err, req, res, next) {
    if (res.headersSent) return next(err);
    const { ClassError } = require('./lib/shared/util');
    if (err instanceof ClassError) {
        if (err.status === 429 && err.extra?.retryAfter) res.set('Retry-After', String(err.extra.retryAfter));
        return res.status(err.status).json({ error: err.code, message: err.message });
    }
    if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'bad_json', message: '요청 형식이 올바르지 않습니다.' });
    if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'too_large', message: '보낸 자료가 너무 큽니다.' });
    console.error('[class]', req.method, req.path, err && (err.code || ''), String(err && err.message || '').split(', command was:')[0].slice(0, 200));   // Upstash 오류 글 뒤에 붙는 명령 인자(별명, 답)를 남기지 않는다(R4-4)
    // 저장소 장애(구글 API 5xx, 시간 초과, 연결 끊김)는 다시 시도해도 되는 503, 그 밖은 500
    const upstream = err && (Number(err.status) >= 500 || /deadline|ECONN|ETIMEDOUT|fetch failed|redis/i.test(String(err.code || err.message || '')));
    res.status(upstream ? 503 : 500).json(upstream
        ? { error: 'unavailable', message: '잠시 쓸 수 없어요. 조금 뒤 다시 해 주세요.' }
        : { error: 'server_error', message: '서버에서 문제가 생겼어요.' });
}
let deps = null;
try {
    const { createFbFromEnv } = require('./lib/shared/fb');
    const { createRedisFromEnv } = require('./lib/shared/redis');
    const fb = createFbFromEnv(), redis = createRedisFromEnv();
    if (fb && redis) {
        const { createAuth } = require('./lib/auth');
        const { createGoogleVerifier } = require('./lib/google-id');
        const lessons = require('./lib/lessons');
        deps = { fb, redis, now: Date.now, env: process.env };
        deps.google = createGoogleVerifier({ projectId: process.env.FIREBASE_PROJECT_ID });
        deps.auth = createAuth(deps);
        // 정리 작업: Vercel cron(매일 1회) 또는 CRON_SECRET. 수업 30일, 지난 학년도 반(설계서 9장)
        app.get('/api/maintenance/purge', async (req, res) => {
            const sec = process.env.CRON_SECRET;
            if (!sec || req.get('authorization') !== `Bearer ${sec}`) return res.status(401).json({ error: 'unauthorized' });
            try { res.json(await require('./lib/purge').createPurge({ fb, redis }).run({ budgetMs: 50000 })); }
            catch (e) { console.error('[class purge]', e.message); res.status(500).json({ error: 'purge_failed', message: '정리 작업이 실패했어요.' }); }
        });
        deps.lessonGuard = lessons.assertLessonWritable;
        mountApi(deps);
    }
} catch (e) { console.error('api mount failed:', e.message); deps = null; }
app.use('/api', (req, res) => res.status(deps ? 404 : 503).json(deps
    ? { error: 'not_found', message: '없는 주소예요.' }
    : { error: 'not_ready', message: '서버 설정이 아직 끝나지 않았어요.' }));
app.use('/api', errorHandler);

// 화면 CSP(L17). 지금은 Report-Only: 어긋나도 막지 않고 브라우저 콘솔에만 남는다. 실제 구글 로그인과 구독에서 위반 0 을 본 뒤 막는 머리로 바꾼다(docs/loop/L17-c.md).
// 운영의 정적 파일은 CDN 이 내주어 이 서버를 지나지 않으므로 vercel.json headers 에도 같은 값이 있다(tests/server.test.js 가 같은지 본다). 바꿀 때는 두 곳을 함께.
const CSP_HEADER = 'Content-Security-Policy-Report-Only';
const PAGE_CSP = [
    "default-src 'self'",
    // gstatic: Firebase SDK, apis.google.com: 구글 로그인 창, blob 과 wasm: 해시를 확인한 문서 변환기(public/convert, quiz-extract.js)
    "script-src 'self' blob: 'wasm-unsafe-eval' https://www.gstatic.com https://apis.google.com",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
    "font-src 'self' data: blob: https://cdn.jsdelivr.net",
    // cleardot.gif: Firestore SDK 가 연결이 안 될 때 인터넷이 되는지 보는 그림
    "img-src 'self' data: blob: https://www.google.com/images/cleardot.gif",
    "connect-src 'self' blob: https://firestore.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://cdn.jsdelivr.net https://unpkg.com",
    "frame-src 'self' https://*.firebaseapp.com",
    "frame-ancestors 'self'",
    "form-action 'self'",
    "base-uri 'self'",
    "object-src 'none'"
].join('; ');
app.use((req, res, next) => { res.set(CSP_HEADER, PAGE_CSP); next(); });

// 정적 파일: Vercel 에서는 CDN 이 public/ 을 먼저 내주지만 주소 맨 앞(/)은 함수로 오므로 직접 돌려준다(절대 경로 — 함수 안 작업 폴더가 다를 수 있음)
const PUBLIC_DIR = require('path').join(__dirname, 'public');
app.get(['/', '/index.html'], (req, res) => res.set('Cache-Control', 'no-cache').sendFile(require('path').join(PUBLIC_DIR, 'index.html')));
app.use(express.static(PUBLIC_DIR));

if (require.main === module) {
    const port = process.env.PORT || 3300;
    app.listen(port, () => console.log(`zzoom-class http://localhost:${port}`));
}
module.exports = app;
module.exports.serviceAccountOk = serviceAccountOk;
module.exports.PAGE_CSP = PAGE_CSP;
module.exports.mountApi = mountApi;
module.exports.errorHandler = errorHandler;
