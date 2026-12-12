// 쭘 수업 서버와 Firebase 연결 — 경로와 응답 모양은 이 파일 한 곳에만 둔다(설계서 10장, 계약 PHASE1-CONTRACT.md).
// 화면 모듈은 fetch 나 Firebase 를 직접 부르지 않고 이 함수들만 쓴다.
//
// Firebase 앱은 둘(설계서 5-1):
//   기본 앱(이름 없음) = 교사 구글 로그인 세션(반 목록, 반 만들기). 교사 API 는 이 앱의 ID 토큰을 Authorization 에 싣는다.
//   'class' 앱 = 서버가 준 맞춤 토큰으로 로그인, Firestore(DB zzoom) 구독 전용. inMemory(기기에 남기지 않음).

const FB_VER = '10.12.0';
const FB = n => `https://www.gstatic.com/firebasejs/${FB_VER}/firebase-${n}.js`;
const DB_NAME = 'zzoom';               // 쭘과 같은 서울 DB. 서버 lib/shared/fb.js 와 같아야 한다
const REFRESH_MS = 50 * 60000;         // 맞춤 토큰 1시간, 50분마다 갱신
const PASS_KEY = 'class_pass';         // 학생 출입증 {pass, rid, no, nick, personal}

export class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message || code); this.name = 'ApiError'; this.status = status; this.code = code; this.extra = extra || {};
  }
}

// ================= 기본 요청 =================
async function request(method, path, { body, headers = {}, timeout = 20000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  let r;
  try {
    r = await fetch('/api' + path, {
      method, signal: ctl.signal,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
  } catch (e) {
    throw new ApiError(0, 'network', '인터넷 연결을 확인해 주세요.');
  } finally { clearTimeout(t); }
  let j = null;
  try { j = await r.json(); } catch { /* 빈 응답 */ }
  if (!r.ok) {
    const retryAfter = Number(r.headers.get('Retry-After')) || 0;
    throw new ApiError(r.status, j?.error || 'http_' + r.status, j?.message || '잠시 뒤 다시 해 주세요.', { ...(j || {}), retryAfter });
  }
  return j || {};
}
// 429 는 서버가 알려 준 시간(없으면 1~5초 흩뜨려) 뒤 한 번 더(설계서 5-2)
async function withRetry429(fn) {
  try { return await fn(); }
  catch (e) {
    if (!(e instanceof ApiError) || e.status !== 429) throw e;
    const wait = (e.extra.retryAfter ? e.extra.retryAfter * 1000 : 1000) + Math.random() * 4000;
    await new Promise(r => setTimeout(r, wait));
    return fn();
  }
}

// ================= Firebase =================
let fbp = null;
export function firebase() {
  if (fbp) return fbp;
  fbp = (async () => {
    const cfg = await request('GET', '/config');
    if (!cfg || !cfg.apiKey) throw new ApiError(503, 'no_firebase_config', '실시간 연결 설정을 가져오지 못했어요.');
    const [A, Au, F] = await Promise.all([import(FB('app')), import(FB('auth')), import(FB('firestore'))]);
    const gApp = A.getApps().find(a => a.name === '[DEFAULT]') || A.initializeApp(cfg);
    const gAuth = Au.getAuth(gApp);
    const cApp = A.getApps().find(a => a.name === 'class') || A.initializeApp(cfg, 'class');
    let cAuth;
    try { cAuth = Au.initializeAuth(cApp, { persistence: Au.inMemoryPersistence }); } catch { cAuth = Au.getAuth(cApp); }
    // 공용 기기가 기본이라 Firestore 오프라인 저장을 켜지 않는다(설계서 5-3). 메모리 캐시만.
    const db = F.getFirestore(cApp, DB_NAME);
    return { A, Au, F, gApp, gAuth, cApp, cAuth, db };
  })();
  fbp.catch(() => { fbp = null; });
  return fbp;
}

// ---- 교사 구글 로그인(기본 앱) ----
export async function googleSignIn() {
  const f = await firebase();
  const p = new f.Au.GoogleAuthProvider();
  p.setCustomParameters({ prompt: 'select_account' });
  try { await f.Au.signInWithPopup(f.gAuth, p); }
  catch (e) {
    const c = String(e?.code || '');
    if (c.includes('popup-closed') || c.includes('cancelled-popup')) throw new ApiError(0, 'popup_closed', '로그인 창이 닫혔어요. 다시 눌러 주세요.');
    if (c.includes('popup-blocked')) throw new ApiError(0, 'popup_blocked', '브라우저가 로그인 창을 막았어요. 팝업을 허용한 뒤 다시 눌러 주세요.');
    if (c.includes('unauthorized-domain')) throw new ApiError(0, 'unauthorized_domain', '이 주소에서는 구글 로그인이 아직 허용되지 않았어요.');
    if (c.includes('operation-not-allowed')) throw new ApiError(0, 'google_off', '구글 로그인이 아직 켜져 있지 않아요(관리자 설정).');
    throw new ApiError(0, 'google_failed', '구글 로그인에 실패했어요. 다시 눌러 주세요.');
  }
}
export async function googleUser() {
  const f = await firebase();
  if (f.gAuth.currentUser) return f.gAuth.currentUser;
  // 새로 고침 뒤에는 기본 앱이 저장된 로그인을 되살릴 때까지 잠깐 기다린다
  return new Promise(res => { const off = f.Au.onAuthStateChanged(f.gAuth, u => { off(); res(u); }); });
}
export async function googleSignOut() {
  const f = await firebase();
  try { await f.Au.signOut(f.gAuth); } catch { /* 무시 */ }
  await classSignOut();
}
async function teacherHeaders() {
  const u = await googleUser();
  if (!u) throw new ApiError(401, 'login_required', '다시 로그인해 주세요.');
  return { Authorization: 'Bearer ' + await u.getIdToken() };
}
const tcall = async (method, path, body) => request(method, path, { body, headers: await teacherHeaders() });

// ---- 맞춤 토큰('class' 앱) ----
let classTimer = null;
let classCtx = null;   // { kind:'teacher'|'student', rid, lid }
async function classSignIn(token) {
  const f = await firebase();
  await f.Au.signInWithCustomToken(f.cAuth, token);
  return f;
}
export async function classSignOut() {
  clearInterval(classTimer); classTimer = null; classCtx = null;
  if (!fbp) return;
  try { const f = await fbp; await f.Au.signOut(f.cAuth); } catch { /* 무시 */ }
}
function startRefresh(onLesson) {
  clearInterval(classTimer);
  classTimer = setInterval(async () => {
    try {
      const r = await refresh();
      if (r.token) await classSignIn(r.token);
      if (onLesson) onLesson(r.lid || '');
    } catch (e) { if (onLesson) onLesson(null, e); }
  }, REFRESH_MS);
}

// ================= 교사 API =================
// 응답 모양 가정(줄 B 와 맞출 것): { teacher: {name, consentVer} | null, rooms: [{rid, name, seats, liveLid?}] }
export const teacherSession = () => tcall('POST', '/teacher/session', {});
export const teacherConsent = (ver, name) => tcall('POST', '/teacher/consent', { ver, name });
export const teacherLeave = () => tcall('DELETE', '/teacher');
// { room: {rid, name, seats}, codes: [{no, code}] } — 코드 원문은 이 응답에서 한 번만
export const createRoom = (name, seats) => tcall('POST', '/rooms', { name, seats });
export const reissueCode = (rid, no) => tcall('POST', `/rooms/${enc(rid)}/seats/${no}/reissue`, {});   // { code }
export const reassignSeat = (rid, no) => tcall('POST', `/rooms/${enc(rid)}/seats/${no}/reassign`, {}); // { code }
export const kickSeat = (rid, no) => tcall('POST', `/rooms/${enc(rid)}/seats/${no}/kick`, {});         // { blockedUntil }
export const unblockSeat = (rid, no) => tcall('POST', `/rooms/${enc(rid)}/seats/${no}/unblock`, {});
// { lesson: {lid, closeAt}, token?, until? }
export const openLesson = rid => tcall('POST', `/rooms/${enc(rid)}/lessons`, {});
export const lessonState = (lid, patch) => tcall('POST', `/lessons/${enc(lid)}/state`, patch);
export const closeLesson = lid => tcall('POST', `/lessons/${enc(lid)}/state`, { status: 'ended' });

// 교사의 반 맞춤 토큰으로 'class' 앱 로그인(lid 가 있으면 수업 토큰)
export async function teacherEnterRoom(rid, lid = '') {
  const r = await tcall('POST', `/rooms/${enc(rid)}/teacher`, lid ? { lid } : {});
  const f = await classSignIn(r.token);
  classCtx = { kind: 'teacher', rid, lid };
  startRefresh();
  return f;
}

// ================= 학생 출입증 =================
// 공용 기기가 기본: sessionStorage(탭을 닫으면 사라짐). 반 설정 personalDevices 일 때만 localStorage(설계서 5-3).
export function loadPass() {
  for (const st of [sessionStorage, localStorage]) {
    try { const v = JSON.parse(st.getItem(PASS_KEY) || 'null'); if (v && v.pass) return v; } catch { /* 무시 */ }
  }
  return null;
}
function savePass(p) {
  try { sessionStorage.removeItem(PASS_KEY); localStorage.removeItem(PASS_KEY); } catch { /* 무시 */ }
  try { (p.personal ? localStorage : sessionStorage).setItem(PASS_KEY, JSON.stringify(p)); } catch { /* 무시 */ }
}
export function clearPass() {
  try { sessionStorage.removeItem(PASS_KEY); localStorage.removeItem(PASS_KEY); } catch { /* 무시 */ }
}
const passHeaders = () => { const p = loadPass(); return p ? { 'X-Class-Pass': p.pass } : {}; };

// 학생 입장. 응답 가정: { pass, rid, no, nick, personalDevices, token, until, lid? }
// 오류: 400 bad_code, 403 blocked({blockedUntil}), 409 nick_required(처음이라 별명 필요), 429 rate_limited
export async function join(code, nick) {
  const r = await withRetry429(() => request('POST', '/join', { body: { code, ...(nick ? { nick } : {}) } }));
  savePass({ pass: r.pass, rid: r.rid, no: r.no, nick: r.nick || nick || '', personal: !!r.personalDevices });
  if (r.token) await classSignIn(r.token);
  classCtx = { kind: 'student', rid: r.rid, lid: r.lid || '' };
  startRefresh();
  return r;
}
// 반 토큰과(진행 중 수업이 있으면) 수업 토큰. 응답 가정: { token, until, lid? }
export async function refresh() {
  if (classCtx?.kind === 'teacher') {
    return tcall('POST', '/refresh', { rid: classCtx.rid, ...(classCtx.lid ? { lid: classCtx.lid } : {}) });
  }
  return request('POST', '/refresh', { body: {}, headers: passHeaders() });
}
// 저장된 출입증으로 다시 들어가기(새로 고침, 무선망 끊김 뒤)
export async function studentResume(onLesson) {
  const p = loadPass();
  if (!p) return null;
  const r = await refresh();
  if (r.token) await classSignIn(r.token);
  classCtx = { kind: 'student', rid: p.rid, lid: r.lid || '' };
  startRefresh(onLesson);
  return { ...p, lid: r.lid || '' };
}
export const studentCall = (method, path, body) => request(method, path, { body, headers: passHeaders() });

// ================= Firestore 구독 =================
// 학생 화면이 수업 문서를 듣는다. 권한 문서가 바뀌어(퇴장, 수업 닫기) 읽기가 막히면 onDenied.
export async function watchDoc(path, onData, onDenied) {
  const f = await firebase();
  return f.F.onSnapshot(f.F.doc(f.db, path), s => onData(s.exists() ? s.data() : null), e => {
    if (String(e?.code || '').includes('permission-denied')) onDenied?.(e); else onDenied?.(e, 'other');
  });
}

// 학생이 막혔거나 내보내진 오류인가
export const isKicked = e => e instanceof ApiError && ['kicked', 'pass_revoked', 'pass_invalid', 'blocked'].includes(e.code);

const enc = encodeURIComponent;
