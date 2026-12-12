// 쭘 수업 서버 — Vercel 서울(icn1) 단일 함수. 정적 파일은 CDN 이 public/ 에서 먼저 서빙한다.
'use strict';
const express = require('express');
const app = express();
app.set('trust proxy', true);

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
        appId: e.FIREBASE_APP_ID || '', storageBucket: e.FIREBASE_STORAGE_BUCKET || '', messagingSenderId: e.FIREBASE_MESSAGING_SENDER_ID || ''
    });
});

app.use('/api', (req, res, next) => classEnabled() ? next()
    : res.status(503).json({ error: 'class_disabled', message: '쭘 수업을 잠시 쉬고 있어요.' }));

// 라우터 조립: 저장소가 없으면(서비스 계정이나 Redis 미설정) 503
function mountApi(deps) {
    const routers = ['./lib/rooms', './lib/lessons', './lib/strokes', './lib/people'];
    for (const m of routers) app.use('/api', require(m).createRouter(deps));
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
            catch (e) { res.status(500).json({ error: 'purge_failed', message: e.message }); }
        });
        deps.lessonGuard = lessons.assertLessonWritable;
        mountApi(deps);
    }
} catch (e) { console.error('api mount failed:', e.message); deps = null; }
app.use('/api', (req, res) => res.status(deps ? 404 : 503).json(deps
    ? { error: 'not_found', message: '없는 주소예요.' }
    : { error: 'not_ready', message: '서버 설정이 아직 끝나지 않았어요.' }));

app.use(express.static('public'));

if (require.main === module) {
    const port = process.env.PORT || 3300;
    app.listen(port, () => console.log(`zzoom-class http://localhost:${port}`));
}
module.exports = app;
module.exports.serviceAccountOk = serviceAccountOk;
module.exports.mountApi = mountApi;
