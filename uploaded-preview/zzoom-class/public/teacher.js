// 교사 화면: 동의 → 구글 로그인 → 화면 이름 → 내 반 목록 → 반 만들기와 코드 카드 인쇄 → 수업 열기 → 수업 화면 틀.
import { h, show, toast, topRight, kstText, errText, fieldError, clearFieldError, focusView } from './ui.js';
import * as api from './api.js';
import { consentView } from './consent.js';
import { qrSvg, joinUrl } from './qr.js';
import { mountLesson } from './lesson.js';

const MAX_STUDENTS = 30;   // 교사 1명당 학생 칸 합계(설계서 5-1)
const CONSENT_STORAGE_KEY = 'class_consent_version';
const consentKeyFor = (uid, version) => JSON.stringify({ uid: String(uid || ''), version: Number(version) });
let me = null;             // { name, consentVer }
let rooms = [];
let settings = null;       // 공개 /api/config 설정
let activeUid = '';
let openLesson = null;     // 지금 열린 수업 화면(mountLesson 이 돌려준 { cleanup })

// 동의 화면으로 보냈는지(그 뒤 catch 가 다른 화면으로 덮지 않게, 감사 3차 L1)
const isConsentErr = e => e && e.code === 'consent_required';

// 동의서 판이 바뀌어 서버가 consent_required 를 주면 동의 단계로 돌린다(감사 2차 N3)
api.setConsentHandler(async () => {
  if (openLesson) { try { openLesson.cleanup(); } catch { /* 이미 정리됨 */ } openLesson = null; }   // 수업 구독과 좌석표 타이머 정리(감사 3차 L1)
  try { api.classSignOut(); } catch { /* 이미 나감 */ }
  activeUid = '';
  api.setExpectedTeacherUid('');
  try { settings = await api.runtimeConfig({ refresh: true }); }
  catch (e) { return failView(e); }
  toast('동의서가 바뀌었어요. 다시 동의해 주세요.');
  consentStep();
});

export async function startTeacher() {
  activeUid = '';
  api.setExpectedTeacherUid('');
  history.replaceState(null, '', '#teacher');
  show(h('p', { class: 'muted' }, '불러오는 중…'));
  try { settings = await api.runtimeConfig(); }
  catch (e) { return failView(e); }

  // 설정이 없는 로컬 미리보기에서도 동의 안내는 읽을 수 있게 Auth 초기화보다 먼저 표시한다.
  if (!settings.apiKey) return consentStep();

  let user = null;
  try { user = await api.googleUser(); } catch (e) { return failView(e); }
  // Firebase Auth에서 복원된 현재 uid와 로컬 동의 표식을 대조하기 전에는 ID 토큰 API를 호출하지 않는다.
  if (!user?.uid || !hasStoredConsent(user.uid, settings.consentVersion)) return consentStep();
  activeUid = String(user.uid);
  api.setExpectedTeacherUid(activeUid);
  return afterLogin();
}

function hasStoredConsent(uid, version) {
  try {
    const stored = JSON.parse(localStorage.getItem(CONSENT_STORAGE_KEY) || 'null');
    return !!stored && stored.uid === String(uid) && Number(stored.version) === Number(version);
  } catch { return false; }
}

function rememberConsentVersion(uid, version) {
  try { localStorage.setItem(CONSENT_STORAGE_KEY, consentKeyFor(uid, version)); }
  catch { /* 저장소를 쓸 수 없으면 다음 방문에 동의를 다시 받는다 */ }
}

// 1) 동의 화면. 동의해야 로그인 단추가 눌린다(설계서 5-1)
function consentStep(busy = false) {
  topRight();
  const view = consentView({
    busy,
    onAgree: async () => {
      consentStep(true);
      try { await api.googleSignIn(); }
      catch (e) { toast(errText(e)); return consentStep(false); }   // 실패하면 다시 누를 수 있게
      let user;
      try { user = await api.googleUser(); }
      catch (e) { return failView(e); }
      if (!user?.uid) { toast('Google 계정을 확인하지 못했어요. 다시 로그인해 주세요.'); return consentStep(false); }
      activeUid = String(user.uid);
      api.setExpectedTeacherUid(activeUid);
      await afterLogin({ agreedNow: true });
    }
  });
  const versionLabel = view.querySelector('label.check span');
  if (versionLabel) versionLabel.textContent = `위 내용을 읽었고 개인정보 수집과 이용에 동의합니다. (동의서 ${settings?.consentVersion || 1}판)`;
  show(view);
}

// 2) 로그인 뒤 서버 세션. 동의 판이 낮거나 이름이 없으면 이름 받기
async function afterLogin({ agreedNow = false } = {}) {
  let currentUser;
  try { currentUser = await api.googleUser(); }
  catch (e) { return failView(e); }
  if (!currentUser?.uid || String(currentUser.uid) !== activeUid) return accountChanged();

  let s;
  try { s = await api.teacherSession(); }
  catch (e) {
    if (e?.code === 'account_changed') return accountChanged();
    if (e.status === 401) { await api.googleSignOut(); return consentStep(); }
    return failView(e);
  }
  // 서버 응답 { consentVer, consented, name, rooms, maxStudents }(lib/rooms.js)
  if (Number(s.consentVer) > settings.consentVersion) {
    toast('서버 동의서 판이 더 최신이에요. 화면을 새로 고쳐 주세요.');
    return failView(new Error('공개 설정을 새로 불러오려면 화면을 새로 고쳐 주세요.'));
  }
  const serverConsented = !!s.consented && Number(s.consentVer) === settings.consentVersion;
  me = serverConsented ? { name: s.name || '', consentVer: s.consentVer } : null;
  rooms = s.rooms || [];
  if (agreedNow) return nameStep();
  if (!me || !me.name) {
    await api.googleSignOut();
    return consentStep();
  }
  roomsView();
}

function nameStep() {
  topRight(signOutBtn());
  const inp = h('input', { id: 'teacher-screen-name', type: 'text', maxlength: '20', placeholder: '예: 3학년 2반 선생님', value: me?.name || '' });
  const save = h('button', { class: 'btn-primary', type: 'button' }, '저장하고 계속');
  const run = async () => {
    const name = inp.value.trim();
    if (!name) return fieldError(inp, '화면 이름을 적어 주세요.');
    clearFieldError(inp);
    save.disabled = true;
    try {
      const user = await api.googleUser();
      if (!user?.uid || String(user.uid) !== activeUid) return accountChanged();
      const saved = await api.teacherConsent(settings.consentVersion, name);
      if (Number(saved.consentVer) !== settings.consentVersion || saved.name !== name) {
        throw new Error('동의와 화면 이름이 서버에 저장됐는지 확인하지 못했어요. 다시 시도해 주세요.');
      }
      const currentUser = await api.googleUser();
      if (!currentUser?.uid || String(currentUser.uid) !== activeUid) return accountChanged();
      // 서버 동의 기록과 화면 이름 저장이 성공한 다음에만 계정별 확인판을 갱신한다.
      rememberConsentVersion(activeUid, settings.consentVersion);
      me = { name, consentVer: settings.consentVersion };
      roomsView();
    } catch (e) {
      if (e?.code === 'account_changed') return accountChanged();
      if (e?.code === 'consent_outdated') {
        activeUid = '';
        api.setExpectedTeacherUid('');
        try { settings = await api.runtimeConfig({ refresh: true }); consentStep(); }
        catch (refreshError) { failView(refreshError); }
        return;
      }
      toast(errText(e)); save.disabled = false;
    }
  };
  save.addEventListener('click', run);
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') run(); });
  show(h('section', { class: 'section stack narrow' },
    h('p', { class: 'muted small' }, '마지막 단계예요'),
    h('h1', {}, '화면 이름'),
    h('p', {}, '학생에게 보일 이름이에요. 실명이 아니어도 됩니다.'),
    h('div', { class: 'field' }, h('label', { for: 'teacher-screen-name' }, '화면 이름'), inp),
    h('div', { class: 'row' }, save)), { focus: false });
  inp.focus();
}

function signOutBtn() {
  return h('button', { class: 'btn-link', type: 'button', onclick: async () => { activeUid = ''; await api.googleSignOut(); location.href = '/'; } }, '로그아웃');
}

function accountChanged() {
  activeUid = '';
  api.setExpectedTeacherUid('');
  toast('로그인 계정이 바뀌었어요. 계정을 확인한 뒤 다시 동의해 주세요.');
  consentStep();
}

// 3) 내 반 목록
// 반이 없으면 '첫 반 만들기'가 화면의 주인공이고, 반이 있으면 목록이 주인공이며 만들기는 단추 뒤에 접어 둔다.
// 반 카드의 주 단추는 '수업 열기' 하나(설계서 1-3: 수업 중 교사가 할 일은 수업 열기 단추 한 번).
function roomsView({ openForm = false } = {}) {
  topRight(h('span', { class: 'muted' }, me?.name || ''), signOutBtn());
  if (settings?.phase < 1) {
    rooms = [];
    return show(h('section', { class: 'section stack narrow' },
      h('h1', {}, '내 반'),
      h('p', { class: 'muted' }, '아직 이용할 수 있는 반이 없어요. 수업 기능을 준비하고 있습니다.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn-plain', type: 'button', onclick: async () => { activeUid = ''; await api.googleSignOut(); location.href = '/'; } }, '로그아웃'),
        h('button', { class: 'btn-link', type: 'button', onclick: leaveFlow }, '탈퇴 요청'))));
  }
  const used = rooms.reduce((n, r) => n + (Number(r.seats) || 0), 0);
  const left = MAX_STUDENTS - used;
  const leave = h('section', { class: 'section' }, h('button', { class: 'btn-link small', type: 'button', onclick: leaveFlow }, '탈퇴 요청(앱 자료 삭제)'));
  if (!rooms.length) {
    return show(h('div', {},
      h('section', { class: 'section stack narrow' },
        h('h1', {}, '첫 반을 만들어요'),
        h('p', {}, '반 이름과 학생 수만 넣으면 학생마다 코드 카드가 만들어져요.'),
        newRoomForm(left, { first: true })),
      leave));
  }
  const list = h('div', { class: 'grid' }, rooms.map(r => h('div', { class: 'card stack' },
    h('h3', {}, r.name),
    h('p', { class: 'muted small' }, `학생 ${r.seats}명`, r.liveLid ? h('span', { class: 'live-tag' }, '수업 중') : null),
    h('div', { class: 'row' },
      h('button', { class: 'btn-primary', type: 'button', onclick: () => startLesson(r) }, r.liveLid ? '수업으로 가기' : '수업 열기'),
      h('button', { class: 'btn-plain', type: 'button', onclick: () => seatsView(r) }, '학생 코드 관리')))));
  const formBox = h('div', { class: 'stack', hidden: !openForm }, newRoomForm(left));
  const toggle = h('button', { class: 'btn-ghost', type: 'button', disabled: left <= 0, 'aria-expanded': String(openForm) },
    left <= 0 ? `학생 칸 ${MAX_STUDENTS}명을 모두 썼어요` : '새 반 만들기');
  toggle.addEventListener('click', () => {
    formBox.hidden = !formBox.hidden;
    toggle.setAttribute('aria-expanded', String(!formBox.hidden));
    if (!formBox.hidden) formBox.querySelector('input')?.focus();
    else focusView();
  });
  show(h('div', {},
    h('section', { class: 'section' },
      h('div', { class: 'row row-between' }, h('h1', {}, '내 반'), h('span', { class: 'muted small' }, `학생 칸 ${used} / ${MAX_STUDENTS}`)),
      list),
    h('section', { class: 'section band stack' }, h('div', { class: 'row' }, toggle), formBox),
    leave));
}

function newRoomForm(left, { first = false } = {}) {
  const name = h('input', { type: 'text', maxlength: '30', placeholder: '예: 4학년 1반 수학', 'aria-label': '반 이름' });
  const seats = h('input', { class: 'input-short', type: 'number', min: '1', max: String(Math.max(1, left)), value: String(Math.min(24, Math.max(1, left))), 'aria-label': '학생 수' });
  const make = h('button', { class: 'btn-primary', type: 'button', disabled: left <= 0 }, '반 만들기');
  make.addEventListener('click', async () => {
    const n = Math.floor(Number(seats.value));
    clearFieldError(name); clearFieldError(seats);
    if (!name.value.trim()) return fieldError(name, '반 이름을 적어 주세요.');
    if (!(n >= 1)) return fieldError(seats, '학생 수를 적어 주세요.');
    if (n > left) return fieldError(seats, `학생은 모두 합해 ${MAX_STUDENTS}명까지예요. 지금 ${left}명 더 만들 수 있어요.`);
    make.disabled = true;
    try {
      const r = await api.createRoom(name.value.trim(), n);
      rooms.push(r.room);
      cardsView(r.room, r.codes || [], true);
    } catch (e) { toast(errText(e)); make.disabled = false; }
  });
  name.addEventListener('keydown', e => { if (e.key === 'Enter') seats.focus(); });
  seats.addEventListener('keydown', e => { if (e.key === 'Enter' && !make.disabled) make.click(); });
  return h('div', { class: 'stack' },
    first ? null : h('h2', {}, '새 반 만들기'),
    left <= 0 ? h('p', { class: 'muted' }, `학생 칸 ${MAX_STUDENTS}명을 모두 썼어요.`) : null,
    h('div', { class: 'row' },
      h('div', { class: 'field' }, h('label', {}, '반 이름'), name),
      h('div', { class: 'field' }, h('label', {}, '학생 수'), seats)),
    h('p', { class: 'muted small' }, '학생 이름은 받지 않아요. 번호마다 개인 코드가 만들어집니다.'),
    h('div', { class: 'row' }, make));
}

// 4) 코드 카드: 코드 원문은 만들 때와 새로 뽑을 때 한 번만 받으므로 이 화면에서 바로 인쇄한다
function cardsView(room, codes, fresh) {
  topRight(h('span', { class: 'muted' }, me?.name || ''), signOutBtn());
  const cards = h('div', { class: 'cards' }, codes.map(({ no, code }) => {
    const raw = String(code).replace(/-/g, '');   // 서버는 'ABCD-EFGH' 로 준다
    const shown = raw.slice(0, 4) + '-' + raw.slice(4);
    code = raw;
    return h('div', { class: 'code-card' },
      h('div', {}, h('div', { class: 'no' }, `${room.name} ${no}번`), h('div', { class: 'code' }, shown)),
      h('div', { class: 'qr', html: qrSvg(joinUrl(code)) }),
      h('div', { class: 'how' }, `쭘 수업(${location.host})에서 코드를 넣거나 QR 을 찍으세요. 다른 친구에게 보여 주지 마세요.`));
  }));
  show(h('div', {},
    h('section', { class: 'section no-print stack' },
      h('h1', {}, fresh ? '학생 코드 카드' : '새로 뽑은 코드'),
      h('p', { class: 'big-note' }, '이 화면을 닫으면 코드를 다시 볼 수 없어요. 지금 인쇄해 주세요.'),
      h('p', { class: 'muted' }, '잃어버린 카드는 학생 코드 관리에서 그 번호만 새로 뽑을 수 있어요.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn-primary', type: 'button', onclick: () => window.print() }, '인쇄하기'),
        h('button', { class: 'btn-ghost', type: 'button', onclick: () => { if (confirmLeaveCards()) roomsView(); } }, '인쇄했어요, 반 목록으로'))),
    cards));
}
function confirmLeaveCards() { return window.confirm('인쇄하셨나요? 이 화면을 닫으면 코드를 다시 볼 수 없어요.'); }

// 5) 학생 코드 관리: 코드 새로 뽑기, 번호 넘기기, 내보내기, 막힘 풀기
function seatsView(room) {
  const rows = [];
  for (let no = 1; no <= room.seats; no++) {
    const act = (label, fn, cls = 'btn-plain') => h('button', { class: cls, type: 'button', onclick: fn, 'aria-label': `${no}번 ${label}` }, label);
    rows.push(h('tr', {},
      h('td', {}, `${no}번`),
      h('td', { class: 'row' },
        act('코드 새로 뽑기', async () => {
          if (!window.confirm(`${no}번 코드를 새로 뽑을까요? 옛 코드로는 더 들어올 수 없어요. 그 학생 기록은 이어집니다.`)) return;
          try { const r = await api.reissueCode(room.rid, no); cardsView(room, [{ no, code: r.code }], false); } catch (e) { toast(errText(e)); }
        }),
        act('다른 학생에게 넘기기', async () => {
          if (!window.confirm(`${no}번을 다른 학생에게 넘길까요? 새 학생은 앞 학생의 기록을 볼 수 없어요.`)) return;
          try { const r = await api.reassignSeat(room.rid, no); cardsView(room, [{ no, code: r.code }], false); } catch (e) { toast(errText(e)); }
        }),
        act('내보내기', async () => {
          if (!window.confirm(`${no}번을 바로 내보낼까요? 이 코드로는 24시간 동안 들어올 수 없어요.`)) return;
          try { const r = await api.kickSeat(room.rid, no); toast(`${no}번을 내보냈어요. ${r.blockedUntil ? kstText(r.blockedUntil) + '까지 막힘' : ''}`); } catch (e) { toast(errText(e)); }
        }),
        act('막힘 풀기', async () => {
          try { await api.unblockSeat(room.rid, no); toast(`${no}번 막힘을 풀었어요.`); } catch (e) { toast(errText(e)); }
        }))));
    rows[rows.length - 1].querySelectorAll('button')[2].classList.add('btn-warn');   // 내보내기는 되돌리기 어려운 일이라 따로 보이게
  }
  show(h('section', { class: 'section stack' },
    h('div', { class: 'row row-between' }, h('h1', {}, `${room.name} 학생 코드`), h('button', { class: 'btn-ghost', type: 'button', onclick: () => roomsView() }, '반 목록')),
    h('p', { class: 'muted small' }, '코드를 잃어버렸으면 그 번호만 새로 뽑아요. 학생 기록은 그대로 이어집니다.'),
    h('table', { class: 'plain seats-table' }, h('tbody', {}, rows))));
}

// 6) 수업 열기와 수업 화면 틀
async function startLesson(room) {
  show(h('p', { class: 'muted' }, '수업을 여는 중…'));
  try {
    let lid = room.liveLid;
    if (!lid) { const r = await api.openLesson(room.rid); lid = r.lid; room.liveLid = lid; }   // 이미 진행 중이면 그 수업(409 lesson_live)
    let entered = await api.teacherEnterRoom(room.rid, lid);
    // 목록에는 '수업 중'이었지만 이미 끝난 수업(닫지 않고 3시간이 지남)이면 끝난 화면에 가두지 않고 새 수업을 연다(감사 2차 N1)
    if (entered.review || entered.status === 'ended') {
      await api.classSignOut();
      room.liveLid = '';
      toast('지난 수업은 저절로 닫혔어요. 새 수업을 열어요.');
      const r = await api.openLesson(room.rid); lid = r.lid; room.liveLid = lid;
      entered = await api.teacherEnterRoom(room.rid, lid);
      if (entered.review || entered.status === 'ended') throw new Error('새 수업을 열지 못했어요. 잠시 뒤 다시 해 주세요.');
    }
    openLesson = mountLesson({ role: 'teacher', room, lid, api, onExit: () => { openLesson = null; room.liveLid = ''; api.classSignOut(); roomsView(); } });
  } catch (e) {
    if (isConsentErr(e)) return;   // 처리기가 이미 동의 화면을 띄웠다. 반 목록으로 덮지 않는다(감사 3차 L1)
    toast(errText(e)); roomsView();
  }
}

async function leaveFlow() {
  if (!window.confirm('탈퇴 요청을 보내면 쭘 수업의 반 접근과 앱 자료 정리가 시작됩니다. 반·수업 하위 자료는 대기열과 정리 작업을 거쳐 삭제되므로 바로 끝나지 않을 수 있습니다. 공유 Firebase Authentication 사용자는 이 앱에서 삭제되지 않고 남습니다. 탈퇴 요청을 보낼까요?')) return;
  try {
    await api.teacherLeave();
    await api.googleSignOut();
    activeUid = '';
    try { localStorage.removeItem(CONSENT_STORAGE_KEY); } catch { /* 동의 표식은 다음 로그인에서 uid와 다시 대조한다 */ }
    topRight();
    show(h('section', { class: 'section stack narrow' },
      h('h1', {}, '탈퇴 요청을 접수했습니다'),
      h('p', { class: 'muted' }, '반과 수업 자료는 대기열과 정리 작업으로 삭제되므로 즉시 완료되지 않을 수 있습니다.'),
      h('p', { class: 'muted' }, '공유 Firebase Authentication 사용자는 이 앱에서 삭제되지 않고 남습니다.'),
      h('button', { class: 'btn-primary', type: 'button', onclick: () => { location.href = '/'; } }, '첫 화면으로')));
  } catch (e) {
    if (e?.code === 'account_changed') return accountChanged();
    toast(errText(e));
  }
}

function failView(e) {
  show(h('section', { class: 'section stack' }, h('h2', {}, '지금은 열 수 없어요'), h('p', { class: 'muted' }, errText(e)),
    h('div', { class: 'row' }, h('button', { class: 'btn-primary', type: 'button', onclick: () => location.reload() }, '다시 시도'))));
}
