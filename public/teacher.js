// 교사 화면: 동의 → 구글 로그인 → 화면 이름 → 내 반 목록 → 반 만들기와 코드 카드 인쇄 → 수업 열기 → 수업 화면 틀.
import { h, show, toast, topRight, kstText, errText } from './ui.js';
import * as api from './api.js';
import { consentView, CONSENT_VER } from './consent.js';
import { qrSvg, joinUrl } from './qr.js';
import { mountLesson } from './lesson.js';

const MAX_STUDENTS = 30;   // 교사 1명당 학생 칸 합계(설계서 5-1)
let me = null;             // { name, consentVer }
let rooms = [];
let openLesson = null;     // 지금 열린 수업 화면(mountLesson 이 돌려준 { cleanup })

// 동의 화면으로 보냈는지(그 뒤 catch 가 다른 화면으로 덮지 않게, 감사 3차 L1)
const isConsentErr = e => e && e.code === 'consent_required';

// 동의서 판이 바뀌어 서버가 consent_required 를 주면 동의 단계로 돌린다(감사 2차 N3)
api.setConsentHandler(() => {
  if (openLesson) { try { openLesson.cleanup(); } catch { /* 이미 정리됨 */ } openLesson = null; }   // 수업 구독과 좌석표 타이머 정리(감사 3차 L1)
  try { api.classSignOut(); } catch { /* 이미 나감 */ }
  sessionStorage.removeItem('class_consent_pending');
  toast('동의서가 바뀌었어요. 다시 동의해 주세요.');
  consentStep();
});

export async function startTeacher() {
  history.replaceState(null, '', '#teacher');
  show(h('p', { class: 'muted' }, '불러오는 중…'));
  let user = null;
  try { user = await api.googleUser(); } catch (e) { return failView(e); }
  if (!user) return consentStep();
  return afterLogin();
}

// 1) 동의 화면. 동의해야 로그인 단추가 눌린다(설계서 5-1)
function consentStep(busy = false) {
  topRight();
  show(consentView({
    busy,
    onAgree: async () => {
      consentStep(true);
      try { await api.googleSignIn(); }
      catch (e) { toast(errText(e)); return consentStep(false); }   // 실패하면 다시 누를 수 있게
      sessionStorage.setItem('class_consent_pending', String(CONSENT_VER));
      afterLogin();
    }
  }));
}

// 2) 로그인 뒤 서버 세션. 동의 판이 낮거나 이름이 없으면 이름 받기
async function afterLogin() {
  let s;
  try { s = await api.teacherSession(); }
  catch (e) {
    if (e.status === 401) { await api.googleSignOut(); return consentStep(); }
    return failView(e);
  }
  // 서버 응답 { consentVer, consented, name, rooms, maxStudents }(lib/rooms.js)
  me = s.consented ? { name: s.name || '', consentVer: s.consentVer } : null;
  rooms = s.rooms || [];
  if (Number(s.consentVer) > CONSENT_VER) { toast('동의서가 바뀌었어요. 화면을 새로 고쳐 주세요.'); }
  const agreedHere = Number(sessionStorage.getItem('class_consent_pending') || 0) >= CONSENT_VER;
  if (!me || !me.name) {
    if (!agreedHere) { await api.googleSignOut(); return consentStep(); }   // 새 동의서는 다시 동의부터
    return nameStep();
  }
  roomsView();
}

function nameStep() {
  topRight(signOutBtn());
  const inp = h('input', { type: 'text', maxlength: '20', placeholder: '예: 3학년 2반 선생님', value: me?.name || '', 'aria-label': '화면 이름' });
  const save = h('button', { class: 'btn-primary', type: 'button' }, '저장하고 계속');
  const run = async () => {
    const name = inp.value.trim();
    if (!name) { toast('화면 이름을 적어 주세요.'); return inp.focus(); }
    save.disabled = true;
    try {
      await api.teacherConsent(CONSENT_VER, name);
      sessionStorage.removeItem('class_consent_pending');
      me = { name, consentVer: CONSENT_VER };
      roomsView();
    } catch (e) { toast(errText(e)); save.disabled = false; }
  };
  save.addEventListener('click', run);
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') run(); });
  show(h('section', { class: 'section stack', style: 'max-width:520px' },
    h('h1', {}, '화면 이름'),
    h('p', {}, '학생과 다른 선생님에게 보일 이름을 적어 주세요. 실명이 아니어도 됩니다.'),
    h('div', { class: 'field' }, h('label', {}, '화면 이름'), inp),
    h('div', { class: 'row' }, save)));
  inp.focus();
}

function signOutBtn() {
  return h('button', { class: 'btn-link', type: 'button', onclick: async () => { await api.googleSignOut(); location.href = '/'; } }, '로그아웃');
}

// 3) 내 반 목록
function roomsView() {
  topRight(h('span', { class: 'muted' }, me?.name || ''), signOutBtn());
  const used = rooms.reduce((n, r) => n + (Number(r.seats) || 0), 0);
  const list = rooms.length
    ? h('div', { class: 'grid' }, rooms.map(r => h('div', { class: 'card stack' },
        h('h3', {}, r.name),
        h('p', { class: 'muted small' }, `학생 ${r.seats}명` + (r.liveLid ? ', 수업 중' : '')),
        h('div', { class: 'row' },
          h('button', { class: 'btn-primary', type: 'button', onclick: () => startLesson(r) }, r.liveLid ? '수업으로 가기' : '수업 열기'),
          h('button', { class: 'btn-plain', type: 'button', onclick: () => seatsView(r) }, '학생 코드 관리')))))
    : h('p', { class: 'muted' }, '아직 만든 반이 없어요.');
  show(h('div', {},
    h('section', { class: 'section' }, h('div', { class: 'row', style: 'justify-content:space-between' }, h('h1', {}, '내 반'), h('span', { class: 'muted small' }, `학생 칸 ${used} / ${MAX_STUDENTS}`)), list),
    h('section', { class: 'section band' }, newRoomForm(MAX_STUDENTS - used)),
    h('section', { class: 'section' }, h('button', { class: 'btn-link small', type: 'button', onclick: leaveFlow }, '탈퇴(반과 반 자료, 동의 기록을 모두 지웁니다)'))
  ));
}

function newRoomForm(left) {
  const name = h('input', { type: 'text', maxlength: '30', placeholder: '예: 4학년 1반 수학' });
  const seats = h('input', { type: 'number', min: '1', max: String(Math.max(1, left)), value: String(Math.min(24, Math.max(1, left))), style: 'width:120px' });
  const make = h('button', { class: 'btn-primary', type: 'button', disabled: left <= 0 }, '반 만들기');
  make.addEventListener('click', async () => {
    const n = Math.floor(Number(seats.value));
    if (!name.value.trim()) return toast('반 이름을 적어 주세요.');
    if (!(n >= 1)) return toast('학생 수를 적어 주세요.');
    if (n > left) return toast(`학생은 모두 합해 ${MAX_STUDENTS}명까지예요. 지금 ${left}명 더 만들 수 있어요.`);
    make.disabled = true;
    try {
      const r = await api.createRoom(name.value.trim(), n);
      rooms.push(r.room);
      cardsView(r.room, r.codes || [], true);
    } catch (e) { toast(errText(e)); make.disabled = false; }
  });
  return h('div', { class: 'stack' },
    h('h2', {}, '새 반 만들기'),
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
    const act = (label, fn, cls = 'btn-plain') => h('button', { class: cls, type: 'button', onclick: fn }, label);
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
  }
  show(h('section', { class: 'section stack' },
    h('div', { class: 'row', style: 'justify-content:space-between' }, h('h1', {}, `${room.name} 학생 코드`), h('button', { class: 'btn-ghost', type: 'button', onclick: roomsView }, '반 목록')),
    h('table', { class: 'plain' }, h('tbody', {}, rows))));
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
  if (!window.confirm('탈퇴하면 선생님의 반, 반 자료, 학생 기록, 동의 기록이 모두 지워지고 되돌릴 수 없어요. 탈퇴할까요?')) return;
  try { await api.teacherLeave(); await api.googleSignOut(); location.href = '/'; } catch (e) { toast(errText(e)); }
}

function failView(e) {
  show(h('section', { class: 'section stack' }, h('h2', {}, '지금은 열 수 없어요'), h('p', { class: 'muted' }, errText(e)),
    h('div', { class: 'row' }, h('button', { class: 'btn-primary', type: 'button', onclick: () => location.reload() }, '다시 시도'))));
}
