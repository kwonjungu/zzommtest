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
// 그림(WebP) 보내고 받기. JSON 이 아닌 몸이라 request 와 따로 둔다
async function requestBlob(method, path, { blob, headers = {}, timeout = 60000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch('/api' + path, { method, signal: ctl.signal, cache: 'no-store', headers: { ...(blob ? { 'Content-Type': 'image/webp' } : {}), ...headers }, body: blob });
    if (!r.ok) { const j = await r.json().catch(() => null); throw new ApiError(r.status, j?.error || 'http_' + r.status, j?.message || '잠시 뒤 다시 해 주세요.', j || {}); }
    return blob ? await r.json().catch(() => ({})) : await r.blob();
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(0, 'network', '인터넷 연결을 확인해 주세요.');
  } finally { clearTimeout(t); }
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
// 동의 판 번호가 바뀌면 서버는 교사 쓰기 어디서든 403 consent_required 를 준다(감사 2차 N3). 한 곳에서 동의 화면으로 돌린다.
let consentHandler = null;
export const setConsentHandler = fn => { consentHandler = fn; };
const tcall = async (method, path, body) => {
  try { return await request(method, path, { body, headers: await teacherHeaders() }); }
  catch (e) {
    if (e instanceof ApiError && e.status === 403 && e.code === 'consent_required' && consentHandler) { try { consentHandler(e); } catch { /* 화면 전환 실패는 원래 오류로 */ } }
    throw e;
  }
};

// ---- 맞춤 토큰('class' 앱) ----
// 수업 토큰에도 rid 클레임이 있어 반 자료 읽기 규칙을 함께 지난다(rules/firestore.class.rules). 그래서 'class' 앱에는
// 진행 수업이 있으면 수업 토큰을, 없으면 반 토큰을 넣는다. 앱 하나에 사용자 하나라 둘을 동시에 들 수 없다.
let classTimer = null;
let classCtx = null;   // { kind:'teacher'|'student', rid, lid }
async function classSignIn(token) {
  const f = await firebase();
  try { await f.Au.signInWithCustomToken(f.cAuth, token); }
  catch (e) {
    console.warn('[class] 맞춤 토큰 로그인 실패', e?.code || e);
    throw new ApiError(0, 'realtime_failed', '실시간 연결을 열지 못했어요. 다시 들어가기를 눌러 주세요.');
  }
  return f;
}
export async function classSignOut() {
  clearInterval(classTimer); classTimer = null; classCtx = null;
  if (!fbp) return;
  try { const f = await fbp; await f.Au.signOut(f.cAuth); } catch { /* 무시 */ }
}
// 50분마다 새 토큰. onLesson(lid) 는 학생 쪽에서 진행 수업이 바뀌었는지 알리는 데 쓴다. 실패하면 onLesson(null, e).
// 노트북을 덮었다 열면 타이머가 늦게 돌아 토큰(1시간)이 먼저 끝날 수 있다. 화면이 다시 보이거나 무선망이 돌아오면 40분 넘었을 때 바로 갱신한다(ADV-d2-tech 1)
let lastRefresh = 0, wakeOn = null;
function startRefresh(onLesson) {
  clearInterval(classTimer);
  lastRefresh = Date.now();
  const run = async () => {
    lastRefresh = Date.now();
    try {
      const r = await refresh();
      if (r.token) await classSignIn(r.token);
      onLesson?.(r.lid || '');
    } catch (e) { onLesson?.(null, e); }
  };
  classTimer = setInterval(run, REFRESH_MS);
  if (wakeOn) { document.removeEventListener('visibilitychange', wakeOn); window.removeEventListener('online', wakeOn); }
  wakeOn = () => { if (classTimer && !document.hidden && Date.now() - lastRefresh > 40 * 60000) run(); };
  document.addEventListener('visibilitychange', wakeOn); window.addEventListener('online', wakeOn);
}
// 선생님 화면의 실시간 연결이 끊기면(토큰 만료, 권한) 조용히 멈추지 않게 화면이 알린다
let lostHandler = null;
export const setRealtimeLost = fn => { lostHandler = fn; };
const lost = e => { if (classCtx?.kind === 'teacher') try { lostHandler?.(e); } catch { /* 무시 */ } };

// ================= 교사 API =================
// POST /teacher/session → { consentVer, consented, name, rooms:[{rid,name,seats,createdAt,settings}], maxStudents }
export const teacherSession = () => tcall('POST', '/teacher/session', {});
// 동의 몸은 {ver, agree:true, name}(lib/rooms.js). 판이 낮으면 409 consent_outdated
export const teacherConsent = (ver, name) => tcall('POST', '/teacher/consent', { ver, agree: true, name });
export const teacherLeave = () => tcall('DELETE', '/teacher');
// { room: {rid, name, seats, settings, createdAt}, codes: [{no, code:'ABCD-EFGH'}], note } — 코드 원문은 이 응답에서 한 번만
export const createRoom = (name, seats) => tcall('POST', '/rooms', { name, seats });
export const reissueCode = (rid, no) => tcall('POST', `/rooms/${enc(rid)}/seats/${no}/reissue`, {});   // { no, code, ver }
export const reassignSeat = (rid, no) => tcall('POST', `/rooms/${enc(rid)}/seats/${no}/reassign`, {}); // { no, code, ver }
export const kickSeat = (rid, no) => tcall('POST', `/rooms/${enc(rid)}/seats/${no}/kick`, {});         // { no, blockedUntil, ver }
export const unblockSeat = (rid, no) => tcall('POST', `/rooms/${enc(rid)}/seats/${no}/unblock`, {});
// 수업 열기 → { lid, lesson, prep? }. 이미 진행 중이면 409 lesson_live 와 그 lid — 그 수업으로 이어 간다
// 다음 수업 준비함이 있으면 서버가 그 수업으로 옮긴다(prep: {moved, pages, questions, kept} 또는 {error, message}). keepPrep 이면 준비함을 남긴다
export async function openLesson(rid, mode, { keepPrep = false } = {}) {
  try { return await tcall('POST', `/rooms/${enc(rid)}/lessons`, { ...(mode ? { mode } : {}), ...(keepPrep ? { keepPrep: true } : {}) }); }
  catch (e) { if (e.code === 'lesson_live' && e.extra.lid) return { lid: e.extra.lid, resumed: true }; throw e; }
}
// { page, locks:{draw,chat}, attention, mode:'shared'|'mine', shownSid }
export const lessonState = (lid, patch) => tcall('POST', `/lessons/${enc(lid)}/state`, patch);
export const closeLesson = lid => tcall('POST', `/lessons/${enc(lid)}/close`, {});
// 띄우기: 학생 sid 의 그 쪽 선을 shown 에 사본으로(교사)
export const showStudent = (lid, sid, page) => tcall('POST', `/lessons/${enc(lid)}/show`, { sid, page });
export const hideStudent = lid => tcall('DELETE', `/lessons/${enc(lid)}/show`);
export const teacherPost = (path, body) => tcall('POST', path, body);
export const teacherDelete = path => tcall('DELETE', path);
export const teacherPatch = (path, body) => tcall('PATCH', path, body);
export const teacherGet = path => tcall('GET', path);
// 화면 모듈(과제, 투표, 퀴즈)에 넘기는 범용 호출: 교사는 구글 ID 토큰, 학생은 출입증 머리
export const teacherCall = (method, path, body) => tcall(method, path, body);

async function teacherToken(rid, lid) {
  return lid ? tcall('POST', `/lessons/${enc(lid)}/teacher-token`, {})   // { lid, token, until }
    : tcall('POST', `/rooms/${enc(rid)}/teacher`, {});                    // { token, until }
}
// 교사의 맞춤 토큰으로 'class' 앱 로그인(lid 가 있으면 수업 토큰)
// 돌려주는 값: { f, status, review } — review 이면 이미 끝난 수업(3시간 자동 닫기 등, 감사 2차 N1)
export async function teacherEnterRoom(rid, lid = '') {
  const r = await teacherToken(rid, lid);
  const f = await classSignIn(r.token);
  classCtx = { kind: 'teacher', rid, lid };
  startRefresh();
  return { f, status: r.status || '', review: !!r.review };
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
export const passValue = () => loadPass()?.pass || '';

// ================= 초기 앱: 자료, 수업 순서, 진행, 질문(docs/MVP.md) =================
// 다음 수업 준비함(lib/prep.js): 수업 id 자리에 prepKey(rid) 를 넣으면 같은 함수가 반의 준비함 경로(/rooms/:rid/prep)를 부른다.
// 그래서 수업 내용 화면(runbar.js), 문서 올리기, 질문 만들기를 준비함에서도 그대로 쓴다. 준비함은 선생님만 쓴다
const PREP = 'prep:';
export const prepKey = rid => PREP + rid;
export const isPrep = lid => String(lid || '').startsWith(PREP);
const L = lid => isPrep(lid) ? `/rooms/${enc(lid.slice(PREP.length))}/prep` : `/lessons/${enc(lid)}`;
export const createAsset = (lid, { name, pages, kind }) => tcall('POST', `${L(lid)}/assets`, { name, pages, kind });
export const uploadPage = async (lid, assetId, n, blob, thumb) => requestBlob('PUT', `${L(lid)}/assets/${enc(assetId)}/pages/${n}${thumb ? '?thumb=1' : ''}`, { blob, headers: await teacherHeaders() });
export const finishAsset = (lid, assetId) => tcall('POST', `${L(lid)}/assets/${enc(assetId)}/done`, {});
export const library = lid => tcall('GET', `${L(lid)}/library`);
export const copyAsset = async (lid, fromLid, assetId) => request('POST', `${L(lid)}/assets/copy`, { body: { fromLid, assetId }, headers: await teacherHeaders(), timeout: 60000 });   // 쪽이 많으면 오래 걸린다
export const planGet = lid => tcall('GET', `${L(lid)}/plan`);
export const planEdit = (lid, op) => tcall('POST', `${L(lid)}/plan`, op);
export const step = (lid, stepId, baseVer) => tcall('POST', `${L(lid)}/step`, { stepId, baseVer });
export const draft = (lid, { kind, text, options }) => tcall('POST', `${L(lid)}/drafts`, { op: 'create', kind, question: text, options });
export const drafts = lid => tcall('GET', `${L(lid)}/drafts`);
export const activity = lid => tcall('GET', `${L(lid)}/activity`);
export const pollTally = (lid, pid) => tcall('GET', `${L(lid)}/polls/${enc(pid)}/tally`);
export const pollClose = (lid, pid) => tcall('POST', `${L(lid)}/polls/${enc(pid)}/close`, {});
export const pollReveal = (lid, pid, picks = []) => tcall('POST', `${L(lid)}/polls/${enc(pid)}/reveal`, { picks });
// 쪽 그림: 교사는 구글 토큰, 학생은 출입증. 주소를 남기지 않고 그때마다 서버가 권한을 본다(D-T03-2)
export const pageBlob = async (lid, pageNo, { thumb = false } = {}) => requestBlob('GET', `${L(lid)}/pages/${pageNo}${thumb ? '?thumb=1' : ''}`, { headers: classCtx?.kind === 'teacher' || isPrep(lid) ? await teacherHeaders() : passHeaders() });
export const pageImage = async (lid, pageNo, opt) => URL.createObjectURL(await pageBlob(lid, pageNo, opt));
export const studentCall = (method, path, body) => request(method, path, { body: body ?? (method === 'GET' ? undefined : {}), headers: passHeaders() });
// 자동 퀴즈 문항 만들기(교사, Solar). 글은 교사 브라우저에서 뽑아 보낸다(설계서 7-6)
// 퀴즈 도우미 쭈미(lib/quiz-agent.js): 묻기, 만들기, 고치기. 만들고 다시 풀기까지 하므로 오래 걸릴 수 있다
export const quizAgent = async (rid, body) => request('POST', `/rooms/${enc(rid)}/quiz/agent`, { body, headers: await teacherHeaders(), timeout: 90000 });
// 글자 없는 쪽 그림 한 장의 글을 읽는다(lib/quiz-ocr.js). 몸은 그림 그대로
export const quizOcr = async (rid, blob, { confirmed = false } = {}) => {
  const r = await fetch(`/api/rooms/${enc(rid)}/quiz/ocr`, { method: 'POST', headers: { ...(await teacherHeaders()), 'Content-Type': String(blob.type || 'image/jpeg').split(';')[0], ...(confirmed ? { 'X-Class-Confirmed': '1' } : {}) }, body: blob }).catch(() => { throw new ApiError(0, 'network', '인터넷 연결을 확인해 주세요.'); });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new ApiError(r.status, j?.error || 'http_' + r.status, j?.message || '잠시 뒤 다시 해 주세요.', j || {});
  return j;
};
export const quizGenerate = (rid, text, grade, kinds, { confirmed = false, count = 10 } = {}) => tcall('POST', `/rooms/${enc(rid)}/quiz/generate`, { text, grade, kinds, confirmed, count });

// 서버의 학생 토큰 응답을 펴서 쓰기 쉽게: { token(문자열, 수업 토큰이 있으면 그것), lid }
function flatTokens(r) {
  const lesson = r.lesson && r.lesson.token ? r.lesson : null;
  return { ...r, lid: lesson ? lesson.lid : '', token: lesson ? lesson.token : (r.token?.token || ''), roomToken: r.token?.token || '' };
}

// 학생 입장. 서버 응답 { pass, rid, no, nick, roomName, personalDevices, token:{token,until}, lesson:{lid,token,until}|null }
// 오류: 404 code_wrong, 403 blocked({until}), 409 nick_required({no}), 429 rate_limited
// 이 기기의 무작위 번호(학생 정보가 아니다). 서버가 기기마다 틀린 코드 횟수를 세어, 한 학생이 학교망 전체를 막지 못하게 한다(R4-4)
function deviceId() {
  try {
    let d = localStorage.getItem('zz_device');
    if (!d) { d = [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem('zz_device', d); }
    return d;
  } catch { return ''; }
}
export async function join(code, nick) {
  const raw = await withRetry429(() => request('POST', '/join', { body: { code, ...(nick ? { nick } : {}) }, headers: { 'X-Device-Id': deviceId() } }));
  const r = flatTokens(raw);
  savePass({ pass: r.pass, rid: r.rid, no: r.no, nick: r.nick || nick || '', personal: !!r.personalDevices, roomName: r.roomName || '' });
  if (r.token) await classSignIn(r.token);
  classCtx = { kind: 'student', rid: r.rid, lid: r.lid };
  startRefresh();
  return r;
}
// 반 토큰과(진행 중 수업이 있으면) 수업 토큰. 교사는 지금 들고 있는 반이나 수업의 토큰을 다시 받는다.
export async function refresh() {
  if (classCtx?.kind === 'teacher') {
    const r = await teacherToken(classCtx.rid, classCtx.lid);
    return { token: r.token, lid: classCtx.lid };
  }
  return flatTokens(await request('POST', '/refresh', { body: {}, headers: passHeaders() }));
}
// 저장된 출입증으로 다시 들어가기(새로 고침, 무선망 끊김 뒤)
export async function studentResume(onLesson) {
  const p = loadPass();
  if (!p) return null;
  const r = await refresh();
  if (r.token) await classSignIn(r.token);
  classCtx = { kind: 'student', rid: p.rid, lid: r.lid };
  startRefresh(onLesson);
  return { ...p, lid: r.lid };
}
// 학생이 수업에 들어갈 때: 수업 토큰으로 'class' 앱 다시 로그인
export async function studentEnterLesson(lid, onLesson) {
  const r = await refresh();
  if (!r.lid || r.lid !== lid) return { lid: r.lid };
  await classSignIn(r.token);
  classCtx = { kind: 'student', rid: loadPass()?.rid || '', lid };
  startRefresh(onLesson);
  return { lid };
}
// 지금 'class' 앱 토큰의 클레임(학생 sid 와 no 는 서버 응답에 없고 토큰에만 있다)
export async function classClaims() {
  const f = await firebase();
  const u = f.cAuth.currentUser;
  if (!u) return {};
  try { return (await u.getIdTokenResult()).claims || {}; } catch { return {}; }
}

// ================= Firestore 구독 =================
// 학생 화면이 수업 문서를 듣는다. 권한 문서가 바뀌어(퇴장, 수업 닫기) 읽기가 막히면 onDenied.
export async function watchDoc(path, onData, onDenied) {
  const f = await firebase();
  return f.F.onSnapshot(f.F.doc(f.db, path), s => onData(s.exists() ? s.data() : null), e => {
    lost(e);
    if (String(e?.code || '').includes('permission-denied')) onDenied?.(e); else onDenied?.(e, 'other');
  });
}

// 컬렉션 구독(쿼리). where: [[필드, 연산, 값]], orderBy: [필드, 'asc'|'desc']
export async function watchQuery(path, { where = [], orderBy = null, limit = 0 } = {}, onDocs, onDenied) {
  const f = await firebase();
  const parts = [f.F.collection(f.db, path), ...where.map(w => f.F.where(...w))];
  if (orderBy) parts.push(f.F.orderBy(...orderBy));
  if (limit) parts.push(f.F.limit(limit));
  return f.F.onSnapshot(f.F.query(...parts), s => onDocs(s.docs.map(d => ({ id: d.id, ...d.data() }))), e => {
    lost(e);
    if (String(e?.code || '').includes('permission-denied')) onDenied?.(e); else onDenied?.(e, 'other');
  });
}

// 학생이 막혔거나 내보내진 오류인가(lib/auth.js checkPass 의 오류 코드)
export const isKicked = e => e instanceof ApiError && ['pass_revoked', 'pass_invalid', 'pass_required', 'blocked'].includes(e.code);

const enc = encodeURIComponent;
