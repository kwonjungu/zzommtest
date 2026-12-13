'use strict';
// 로컬 화면 점검용 서버: 가짜 Firestore, 가짜 Redis, 가짜 구글 검증기를 넣어 실제 라우터(lib/*)를 그대로 붙인다.
// 사용: node scripts/dev-fake.js [포트, 기본 3310]
//   화면: Firebase SDK 자리에 흉내 모듈(/dev/firebase-*.js)을 넣어 구글 로그인(교사 t1)과 실시간 구독(0.3초마다 다시 읽기)까지 이 서버만으로 돈다.
//   API 만 볼 때: Authorization: Bearer fake-google:<uid>
//   시작할 때 교사 t1 의 동의와 반 하나(학생 3명)를 만들어 학생 코드를 콘솔에 찍는다.
// 한계: Firestore 보안 규칙은 걸리지 않는다(규칙은 tests/phase2-rules.test.js). 실시간 속도도 실제와 다르다. 127.0.0.1 에만 연다.
const path = require('node:path');
const express = require('express');
const { createFakeFb } = require('../tests/fakes/fake-fb');
const { createFakeStorage } = require('../tests/fakes/fake-storage');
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
const deps = { fb, redis, storage: createFakeStorage(), google, now: Date.now, env: process.env };
deps.auth = createAuth(deps);
deps.lessonGuard = lessons.assertLessonWritable;

const app = express();
app.set('trust proxy', true);
app.get('/api/health', (req, res) => res.json({ ok: true, app: 'zzoom-class', region: 'dev-fake' }));
// 화면이 Firebase 를 초기화할 수 있게 모양만 맞춘 설정(실제 프로젝트가 아님)
app.get('/api/config', (req, res) => res.json({ apiKey: 'dev-fake-key', authDomain: 'localhost', projectId: 'dev-fake', appId: '1:0:web:0', storageBucket: '', messagingSenderId: '0', features: String(process.env.CLASS_FEATURES || '').split(',').filter(Boolean) }));
for (const m of ['../lib/rooms', '../lib/lessons', '../lib/strokes', '../lib/people', '../lib/polls', '../lib/plan', '../lib/materials', '../lib/prep', ...(process.env.CLASS_FEATURES || '').split(',').filter(f => f === 'quiz').flatMap(() => ['../lib/quiz', '../lib/quiz-gen', '../lib/quiz-agent', '../lib/quiz-ocr', '../lib/game'])]) app.use('/api', require(m).createRouter(deps));
app.use('/api', require('../server').errorHandler);
app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));
// ---- Firebase SDK 흉내(화면 점검용) ----
const PUB = path.join(__dirname, '..', 'public');
app.get('/api.js', (req, res) => {
    const src = require('node:fs').readFileSync(path.join(PUB, 'api.js'), 'utf8');
    const out = src.replace(/^const FB = .*$/m, 'const FB = n => `/dev/firebase-${n}.js`;');
    if (out === src) return res.status(500).send('api.js 의 FB 줄을 찾지 못함');
    res.type('js').send(out);
});
app.get('/dev/read', async (req, res) => {
    const { doc, coll, where, order, limit } = req.query;
    if (doc) return res.json({ data: await fb.get(String(doc)) });
    res.json({ docs: await fb.query(String(coll), { where: JSON.parse(where || '[]'), orderBy: order ? JSON.parse(order) : undefined, limit: Number(limit) || undefined }) });
});
// 감사 화면 흐름 전용 고정 자료. 이 흉내 서버의 메모리 Firestore만 바꾼다.
app.get('/dev/seed-quiz', async (req, res) => {
    const rid = String(req.query.rid || '');
    if (!/^r[A-Za-z0-9_-]{8,40}$/.test(rid)) return res.status(400).json({ error: 'bad_room' });
    if (!(await fb.get(`class_rooms/${rid}`))) return res.status(404).json({ error: 'room_not_found' });
    const at = Date.now();
    const items = [
        { type: 'mc', q: '가장 먼저 피는 꽃은?', choices: ['정답-해바라기', '오답-보리', '오답-구름'], answer: 0, explain: '해바라기가 먼저 피어요.', checked: true },
        { type: 'mc', q: '하늘이 맑을 때 보이는 색은?', choices: ['파랑', '빨강', '노랑'], answer: 0, explain: '맑은 하늘은 파랗게 보여요.', checked: true },
        { type: 'mc', q: '봄에 자주 볼 수 있는 것은?', choices: ['새싹', '눈사람', '얼음집'], answer: 0, explain: '봄에는 새싹이 돋아요.', checked: true }
    ];
    const qid = 'qloop01aaaaaa';
    await fb.set(`class_rooms/${rid}/quizzes/${qid}`, { title: 'L01 확인 퀴즈', items, createdAt: at, updatedAt: at });
    res.json({ qid });
});
const SHIM = {
    app: `const apps = [];
export const getApps = () => apps;
export function initializeApp(cfg, name = '[DEFAULT]') { const a = { name }; apps.push(a); return a; }`,
    auth: `export const inMemoryPersistence = {};
const mk = u => u && { uid: u.uid, displayName: '시험 교사', getIdToken: async () => u.token, getIdTokenResult: async () => ({ claims: u.claims || {} }) };
const all = new Map();
export function getAuth(app) {
  if (!all.has(app.name)) { const g = app.name === '[DEFAULT]' && sessionStorage.getItem('dev_google'); all.set(app.name, { app, currentUser: g ? mk({ uid: g, token: 'fake-google:' + g }) : null }); }
  return all.get(app.name);
}
export const initializeAuth = getAuth;
export class GoogleAuthProvider { setCustomParameters() {} }
export async function signInWithPopup(a) { const uid = new URLSearchParams(location.search).get('dev') || 't1'; sessionStorage.setItem('dev_google', uid); a.currentUser = mk({ uid, token: 'fake-google:' + uid }); }
export async function signInWithCustomToken(a, t) { const j = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(t.slice(5).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)))); a.currentUser = mk({ ...j, token: t }); }
export async function signOut(a) { if (a.app.name === '[DEFAULT]') sessionStorage.removeItem('dev_google'); a.currentUser = null; }
export function onAuthStateChanged(a, f) { setTimeout(() => f(a.currentUser)); return () => {}; }`,
    firestore: `export const getFirestore = () => ({});
export const doc = (db, p) => ({ doc: p });
export const collection = (db, p) => ({ coll: p });
export const where = (...w) => ({ w });
export const orderBy = (...o) => ({ o });
export const limit = n => ({ n });
export const query = (c, ...ps) => ({ coll: c.coll, where: ps.filter(p => p.w).map(p => p.w), order: ps.find(p => p.o)?.o, limit: ps.find(p => p.n)?.n });
export function onSnapshot(r, ok) {
  let last, dead = false;
  const q = new URLSearchParams(r.doc ? { doc: r.doc } : { coll: r.coll, where: JSON.stringify(r.where || []), ...(r.order ? { order: JSON.stringify(r.order) } : {}), limit: r.limit || 0 });
  const tick = async () => {
    if (dead) return;
    try {
      const t = await (await fetch('/dev/read?' + q)).text();
      if (!dead && t !== last) { last = t; const j = JSON.parse(t); ok(r.doc ? { exists: () => j.data !== null, data: () => j.data } : { docs: j.docs.map(d => ({ id: d.id, data: () => d.data })) }); }
    } catch (e) { console.warn('[dev]', e.message); }
    setTimeout(tick, 300);
  };
  tick();
  return () => { dead = true; };
}`
};
app.get('/dev/firebase-:n.js', (req, res) => SHIM[req.params.n] ? res.type('js').send(SHIM[req.params.n]) : res.status(404).end());
app.use(express.static(PUB));

const port = Number(process.argv[2]) || 3310;
app.listen(port, '127.0.0.1', async () => {
    console.log(`dev-fake http://localhost:${port}`);
    const base = `http://127.0.0.1:${port}/api`, H = { 'Content-Type': 'application/json', Authorization: 'Bearer fake-google:t1' };
    try {
        await fetch(`${base}/teacher/consent`, { method: 'POST', headers: H, body: JSON.stringify({ ver: require('../lib/auth').CONSENT_VER, agree: true, name: '시험 교사' }) });
        const r = await (await fetch(`${base}/rooms`, { method: 'POST', headers: H, body: JSON.stringify({ name: '시험 반', seats: 3 }) })).json();
        console.log('seed room', r.room?.rid, 'codes', (r.codes || []).map(c => `${c.no}:${c.code}`).join(' '));
    } catch (e) { console.log('seed failed', e.message); }
});
