// 쭘 수업 서버 — Vercel 서울(icn1) 단일 함수. 정적 파일은 CDN 이 public/ 에서 먼저 서빙한다.
'use strict';
const express = require('express');
const app = express();
// trust proxy 를 켜지 않는다: 요청자 IP 는 lib/rooms.js clientIp 가 Vercel 머리(x-real-ip)에서 직접 읽는다(감사 2차 N4)

// 서비스 계정 값이 읽히는지만 본다(값은 절대 내보내지 않는다). JSON 또는 base64 JSON — AIroom lib/zzoom/fb.js 와 같은 규칙.
function serviceAccountOk(raw = process.env.FIREBASE_SERVICE_ACCOUNT, projectId = process.env.FIREBASE_PROJECT_ID) {
    if (!raw) return false;
    try {
        const sa = JSON.parse(raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8'));
        return !!(sa.private_key && sa.client_email && projectId && sa.project_id === projectId);
    } catch { return false; }
}
const classEnabled = () => process.env.CLASS_ENABLED !== '0';   // 비상 스위치(설계서 9장)
const classPhase = () => {
    const phase = Number(process.env.CLASS_PHASE);
    return Number.isInteger(phase) && phase >= 0 ? phase : 0;
};
const consentVersion = () => require('./lib/auth').CONSENT_VER;

const PHASE_ROUTES = [
    // 1단계: 반·학생 입장·수업·판서·접속 상태·손들기
    { phase: 1, method: 'GET', path: /^\/rooms$/ },
    { phase: 1, method: 'POST', path: /^\/(?:rooms|join|refresh)$/ },
    { phase: 1, method: 'POST', path: /^\/rooms\/[^/]+\/(?:teacher|lessons)$/ },
    { phase: 1, method: 'POST', path: /^\/rooms\/[^/]+\/seats\/[^/]+\/(?:reissue|reassign|kick|unblock)$/ },
    { phase: 1, method: 'POST', path: /^\/lessons\/[^/]+\/(?:state|close|teacher-token|token|heartbeat|hand|strokes)$/ },
    { phase: 1, method: 'DELETE', path: /^\/lessons\/[^/]+\/(?:strokes\/[^/]+|show)$/ },
    { phase: 1, method: 'POST', path: /^\/lessons\/[^/]+\/(?:pages\/[^/]+\/clear|show)$/ },
    // 2단계: 과제와 투표
    { phase: 2, method: ['POST', 'PATCH'], path: /^\/rooms\/[^/]+\/tasks(?:\/.*)?$/ },
    { phase: 2, method: ['POST', 'GET'], path: /^\/lessons\/[^/]+\/polls(?:\/.*)?$/ },
    // 퀴즈 API는 출처가 검증되는 교사 자료 ID와 명시적 확인을 구현하고 별도 시험·승인을 받을 때까지 닫아 둔다.
];

// 단계가 올라가도 명시된 경로만 연다. 아직 계약이 없는 API 는 모든 단계에서 닫힌다.
function phaseGate(req, res, next) {
    const path = req.path.replace(/\/+$/, '') || '/';
    const common = (req.method === 'POST' && (path === '/teacher/session' || path === '/teacher/consent'))
        || (req.method === 'DELETE' && path === '/teacher');
    const allowed = common || PHASE_ROUTES.some(route => classPhase() >= route.phase
        && (route.method === '*' || (Array.isArray(route.method) ? route.method.includes(req.method) : req.method === route.method))
        && route.path.test(path));
    if (allowed) return next();
    res.set('Cache-Control', 'no-store').status(423).json({
        error: 'phase_locked', message: '이 기능은 아직 열리지 않았어요.', phase: classPhase()
    });
}

let deps = null;
function createPurgeHandler({ getDeps = () => deps, env = process.env } = {}) {
    return async (req, res) => {
        const secret = env.CRON_SECRET;
        if (!secret || req.get('authorization') !== `Bearer ${secret}`) {
            return res.status(401).json({ error: 'unauthorized' });
        }
        if (!classEnabled()) {
            return res.status(503).json({ error: 'class_disabled', message: '쭘 수업을 잠시 쉬고 있어요.' });
        }
        const current = getDeps();
        if (!current?.fb || !current?.redis) {
            return res.status(503).json({ error: 'not_ready', message: '서버 설정이 아직 끝나지 않았어요.' });
        }
        try {
            res.json(await require('./lib/purge').createPurge({ fb: current.fb, redis: current.redis }).run({ budgetMs: 50000 }));
        } catch (e) {
            console.error('[class purge]', e.message);
            res.status(500).json({ error: 'purge_failed', message: '정리 작업이 실패했어요.' });
        }
    };
}

function createVerifierForFb({ createGoogleVerifier, projectId, fb }) {
    return createGoogleVerifier({
        projectId,
        lookupAuthUser: uid => fb.getAuthUser(uid),
        requireRevocation: true
    });
}

app.get('/api/health', (req, res) => {
    res.set('Cache-Control', 'no-store').json({
        ok: true, app: 'zzoom-class', region: process.env.VERCEL_REGION || 'local',
        serviceAccount: serviceAccountOk(), enabled: classEnabled(), phase: classPhase(), at: Date.now()
    });
});

// 화면이 쓸 Firebase 웹 설정(공개 값만)
app.get('/api/config', (req, res) => {
    const e = process.env;
    res.set('Cache-Control', 'no-store').json({
        phase: classPhase(), consentVersion: consentVersion(),
        apiKey: e.FIREBASE_API_KEY || '', authDomain: e.FIREBASE_AUTH_DOMAIN || '', projectId: e.FIREBASE_PROJECT_ID || '',
        appId: e.FIREBASE_APP_ID || '', storageBucket: e.FIREBASE_STORAGE_BUCKET || '', messagingSenderId: e.FIREBASE_MESSAGING_SENDER_ID || ''
    });
});

// 관리 경로를 일반 phase/활성 게이트보다 먼저 등록해 공개 요청에는 항상 인증 오류를 돌려준다.
app.get('/api/maintenance/purge', createPurgeHandler());
app.use('/api', (req, res, next) => classEnabled() ? next()
    : res.status(503).json({ error: 'class_disabled', message: '쭘 수업을 잠시 쉬고 있어요.' }));
app.use('/api', phaseGate);

// 라우터 조립: 저장소가 없으면(서비스 계정이나 Redis 미설정) 503. target 을 받아 시험에서도 같은 조립을 쓴다
function mountApi(deps, target = app) {
    const routers = ['./lib/rooms', './lib/lessons', './lib/strokes', './lib/people', './lib/tasks', './lib/polls', './lib/quiz', './lib/quiz-gen'];
    for (const m of routers) target.use('/api', require(m).createRouter(deps));
    return target;
}

function mountApiIfReady(deps, { raw = process.env.FIREBASE_SERVICE_ACCOUNT, projectId = process.env.FIREBASE_PROJECT_ID, target = app } = {}) {
    if (!serviceAccountOk(raw, projectId) || !deps?.fb || !deps?.redis) return false;
    mountApi(deps, target);
    return true;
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
    console.error('[class]', req.method, req.path, err && (err.code || ''), err && err.message);
    // 저장소 장애(구글 API 5xx, 시간 초과, 연결 끊김)는 다시 시도해도 되는 503, 그 밖은 500
    const upstream = err && (Number(err.status) >= 500 || /deadline|ECONN|ETIMEDOUT|fetch failed|redis/i.test(String(err.code || err.message || '')));
    res.status(upstream ? 503 : 500).json(upstream
        ? { error: 'unavailable', message: '잠시 쓸 수 없어요. 조금 뒤 다시 해 주세요.' }
        : { error: 'server_error', message: '서버에서 문제가 생겼어요.' });
}
try {
    if (serviceAccountOk()) {
        const { createFbFromEnv } = require('./lib/shared/fb');
        const { createRedisFromEnv } = require('./lib/shared/redis');
        const fb = createFbFromEnv(), redis = createRedisFromEnv();
        if (fb && redis) {
            const { createAuth } = require('./lib/auth');
            const { createGoogleVerifier } = require('./lib/google-id');
            const lessons = require('./lib/lessons');
            const candidate = { fb, redis, now: Date.now, env: process.env, phase: classPhase };
            candidate.google = createVerifierForFb({ createGoogleVerifier, projectId: process.env.FIREBASE_PROJECT_ID, fb });
            candidate.auth = createAuth(candidate);
            candidate.lessonGuard = lessons.assertLessonWritable;
            if (mountApiIfReady(candidate)) deps = candidate;
        }
    }
} catch (e) { console.error('api mount failed:', e.message); deps = null; }
app.use('/api', (req, res) => res.status(deps ? 404 : 503).json(deps
    ? { error: 'not_found', message: '없는 주소예요.' }
    : { error: 'not_ready', message: '서버 설정이 아직 끝나지 않았어요.' }));
app.use('/api', errorHandler);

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
module.exports.mountApi = mountApi;
module.exports.mountApiIfReady = mountApiIfReady;
module.exports.errorHandler = errorHandler;
module.exports.classPhase = classPhase;
module.exports.phaseGate = phaseGate;
module.exports.createPurgeHandler = createPurgeHandler;
module.exports.createVerifierForFb = createVerifierForFb;
