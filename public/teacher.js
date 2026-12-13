// 교사 화면: 동의 → 구글 로그인 → 화면 이름 → 내 반 목록 → 반 만들기와 코드 카드 인쇄 → 수업 열기 → 수업 화면 틀.
import { h, show, toast, topRight, kstText, errText, fieldError, clearFieldError, focusView } from './ui.js';
import * as api from './api.js';
import { consentView, CONSENT_VER } from './consent.js';
import { qrSvg, joinUrl } from './qr.js';
import { mountLesson } from './lesson.js';
import { mountRunBar } from './runbar.js';

const MAX_STUDENTS = 30;   // 교사 1명당 학생 칸 합계(설계서 5-1)
let me = null;             // { name, consentVer }
let rooms = [];
let openLesson = null;     // 지금 열린 수업 화면(mountLesson 이 돌려준 { cleanup })

// 동의 화면으로 보냈는지(그 뒤 catch 가 다른 화면으로 덮지 않게, 감사 3차 L1)
// 오류 알림은 모양이 다른 알림으로(ui.js toast error)
const toastErr = e => toast(errText(e), undefined, { error: true });
// 누른 단추가 일하는 동안: 잠그고 글을 바꾼다. 돌려주는 함수를 부르면 원래대로
const busyBtn = (b, text) => { const old = b.textContent; b.disabled = true; b.textContent = text; return () => { b.disabled = false; b.textContent = old; }; };
const LAST_ROOM = 'class_last_room';   // 이 컴퓨터에서 마지막에 연 반(반 번호만). 그 반을 맨 위에 크게 둔다
const isConsentErr = e => e && e.code === 'consent_required';

// 동의서 판이 바뀌어 서버가 consent_required 를 주면 동의 단계로 돌린다(감사 2차 N3)
// 실시간 연결이 끊기면 위에 띠를 띄워 다시 연결하게 한다(새로 고치면 하던 수업으로 이어진다)
api.setRealtimeLost(() => {
  if (!openLesson || document.querySelector('.lost-bar')) return;
  document.body.append(h('div', { class: 'lost-bar', role: 'alert' }, '실시간 연결이 끊겼어요. 학생 화면은 그대로예요.',
    h('button', { class: 'btn-primary', type: 'button', onclick: () => location.reload() }, '다시 연결')));
});
api.setConsentHandler(() => {
  if (openPrep) { try { openPrep.destroy(); } catch { /* 이미 정리됨 */ } openPrep = null; }
  if (openLesson) { try { openLesson.cleanup(); } catch { /* 이미 정리됨 */ } openLesson = null; }   // 수업 구독과 좌석표 타이머 정리(감사 3차 L1)
  try { api.classSignOut(); } catch { /* 이미 나감 */ }
  sessionStorage.removeItem('class_consent_pending');
  toast('동의서가 바뀌었어요. 다시 동의해 주세요.');
  consentStep();
});

// 교사 화면을 떠날 때(뒤로 가기로 첫 화면): 준비함과 수업 구독, 타이머를 걷고 반 인증을 푼다(R4-16)
export function stopTeacher() {
  if (openPrep) { try { openPrep.destroy(); } catch { /* 이미 정리됨 */ } openPrep = null; }
  if (openLesson) { try { openLesson.cleanup(); } catch { /* 이미 정리됨 */ } openLesson = null; }
  document.querySelector('.lost-bar')?.remove();
  return api.classSignOut().catch(() => { /* 이미 나감 */ });
}

export async function startTeacher() {
  // 첫 화면에서 들어오면 기록을 하나 쌓아 뒤로 가기가 첫 화면으로 돌아가게 한다(R4-2: 앱 밖으로 나갔다)
  if (location.hash !== '#teacher') history.pushState(null, '', '#teacher'); else history.replaceState(null, '', '#teacher');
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
      catch (e) { toastErr(e); return consentStep(false); }   // 실패하면 다시 누를 수 있게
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
  const save = h('button', { class: 'btn-primary entry-go', type: 'button' }, '저장하고 계속');
  const run = async () => {
    const name = inp.value.trim();
    if (!name) return fieldError(inp, '화면 이름을 적어 주세요.');
    clearFieldError(inp);
    const back = busyBtn(save, '저장하는 중…');
    try {
      await api.teacherConsent(CONSENT_VER, name);
      sessionStorage.removeItem('class_consent_pending');
      me = { name, consentVer: CONSENT_VER };
      roomsView();
    } catch (e) { toastErr(e); back(); }
  };
  save.addEventListener('click', run);
  inp.addEventListener('keydown', e => { if (e.key === 'Enter' && !save.disabled) run(); });
  show(h('section', { class: 'section stack narrow' },
    h('h1', {}, '학생에게 뭐라고 보일까요?'),
    h('p', {}, '실명이 아니어도 됩니다.'),
    h('div', { class: 'field' }, inp),
    save));
  inp.focus();
}

function signOutBtn() {
  return h('button', { class: 'btn-link', type: 'button', onclick: async () => { await api.googleSignOut(); location.href = '/'; } }, '로그아웃');
}

// 3) 내 반 목록
// 들어오자마자 할 일은 '수업 열기' 하나(설계서 1-3). 수업 중인 반, 없으면 마지막에 연 반을 맨 위에 크게 두고 그 단추만 주 단추로 한다.
function roomsView() {
  if (!rooms.length) return newRoomView({ first: true });
  topRight(h('span', { class: 'muted' }, me?.name || ''), signOutBtn());
  const left = seatsLeft();
  let last = '';
  try { last = localStorage.getItem(LAST_ROOM) || ''; } catch { /* 없어도 됨 */ }
  const top = rooms.find(r => r.liveLid) || rooms.find(r => r.rid === last) || rooms[0];
  const card = r => {
    const main = r === top;
    return h('li', { class: 'room-card' + (main ? ' room-card--main' : '') },
      h('div', { class: 'room-info' },
        h('h2', {}, r.name),
        h('p', { class: 'small' }, `학생 ${r.seats}명 `, r.liveLid ? h('span', { class: 'live-tag' }, '수업 중') : null)),
      h('div', { class: 'room-acts' },
        h('button', { class: (main ? 'btn-primary' : 'btn-ghost') + ' room-open', type: 'button', onclick: () => startLesson(r) }, r.liveLid ? '수업으로 가기' : '수업 열기'),
        // 다음 수업 준비함(U-D3-2): 수업을 열지 않았을 때만. 학생은 아무것도 못 본다
        r.liveLid ? null : h('button', { class: 'btn-link room-prep', type: 'button', onclick: () => prepView(r) }, '수업 준비'),
        r.liveLid ? null : h('button', { class: 'btn-link room-history', type: 'button', onclick: () => pastLessonsView(r) }, '지난 수업'),
        h('button', { class: 'btn-link', type: 'button', onclick: () => seatsView(r) }, '학생 코드 관리')));
  };
  show(h('section', { class: 'section stack measure' },
    h('h1', {}, '내 반'),
    h('ul', { class: 'room-list' }, card(top), rooms.filter(r => r !== top).map(card)),
    h('div', { class: 'row' },
      h('button', { class: 'btn-plain', type: 'button', disabled: left <= 0, onclick: () => newRoomView() }, '새 반 만들기'),
      h('span', { class: 'muted small' }, left > 0 ? `학생 ${left}명까지 더 넣을 수 있어요.` : `학생 ${MAX_STUDENTS}명을 모두 썼어요.`)),
    accountBox()));
}

const seatsLeft = () => MAX_STUDENTS - rooms.reduce((n, r) => n + (Number(r.seats) || 0), 0);

// 탈퇴는 드물고 되돌릴 수 없어 접어 둔다
function accountBox() {
  return h('details', { class: 'entry-more' }, h('summary', {}, '계정 관리'),
    h('p', { class: 'small' }, '탈퇴하면 반과 반 자료, 학생 기록, 동의 기록이 모두 지워져요.'),
    h('button', { class: 'btn-warn', type: 'button', onclick: leaveFlow }, '탈퇴하기'));
}

function newRoomView({ first = false } = {}) {
  topRight(h('span', { class: 'muted' }, me?.name || ''), signOutBtn());
  const left = seatsLeft();
  const name = h('input', { id: 'room-name', type: 'text', maxlength: '30', placeholder: '예: 4학년 1반 수학', 'aria-label': '반 이름' });
  const seats = h('input', { id: 'room-seats', class: 'input-short', type: 'number', inputmode: 'numeric', min: '1', max: String(Math.max(1, left)), value: String(Math.min(24, Math.max(1, left))), 'aria-label': '학생 수' });
  const make = h('button', { class: 'btn-primary entry-go', type: 'button' }, '반 만들기');
  make.addEventListener('click', async () => {
    const n = Math.floor(Number(seats.value));
    clearFieldError(name); clearFieldError(seats);
    if (!name.value.trim()) return fieldError(name, '반 이름을 적어 주세요.');
    if (!(n >= 1)) return fieldError(seats, '학생 수를 적어 주세요.');
    if (n > left) return fieldError(seats, `지금은 ${left}명까지 넣을 수 있어요. 모든 반을 합해 ${MAX_STUDENTS}명까지예요.`);
    const back = busyBtn(make, '만드는 중…');
    try {
      const r = await api.createRoom(name.value.trim(), n);
      rooms.push(r.room);
      cardsView(r.room, r.codes || [], true);
    } catch (e) { toastErr(e); back(); }
  });
  name.addEventListener('keydown', e => { if (e.key === 'Enter') seats.focus(); });
  seats.addEventListener('keydown', e => { if (e.key === 'Enter' && !make.disabled) make.click(); });
  show(h('section', { class: 'section stack narrow' },
    h('h1', {}, first ? '첫 반을 만들어요' : '새 반 만들기'),
    h('p', {}, '학생 이름은 받지 않아요. 번호마다 코드 카드가 나와요.'),
    h('div', { class: 'field' }, h('label', { for: 'room-name' }, '반 이름'), name),
    h('div', { class: 'field' }, h('label', { for: 'room-seats' }, '학생 수'), seats),
    make,
    first ? accountBox() : h('div', {}, h('button', { class: 'btn-link', type: 'button', onclick: () => roomsView() }, '반 목록으로'))));
  name.focus();
}

// 4) 코드 카드: 코드 원문은 만들 때와 새로 만들 때 한 번만 받으므로 이 화면에서 바로 인쇄한다
// 창을 닫거나 새로 고치면 코드가 사라지므로, 이 화면이 떠 있는 동안은 브라우저도 한 번 묻는다.
const holdPage = e => { e.preventDefault(); e.returnValue = ''; };
function cardsView(room, codes, fresh) {
  topRight(h('span', { class: 'muted' }, me?.name || ''), signOutBtn());
  window.addEventListener('beforeunload', holdPage);
  const done = () => {
    if (!window.confirm(fresh ? '인쇄하셨나요? 이 화면을 닫으면 코드를 다시 볼 수 없어요.' : '새 코드를 학생에게 주셨나요? 이 화면을 닫으면 코드를 다시 볼 수 없어요.')) return;
    window.removeEventListener('beforeunload', holdPage);
    if (fresh) roomsView(); else seatsView(room, codes[0]?.no);
  };
  const cards = h('div', { class: 'cards' }, codes.map(({ no, code }) => {
    const raw = String(code).replace(/-/g, '');   // 서버는 'ABCD-EFGH' 로 준다
    const shown = raw.slice(0, 4) + '-' + raw.slice(4);
    return h('div', { class: 'code-card' },
      h('div', {}, h('div', { class: 'no' }, `${room.name} ${no}번`), h('div', { class: 'code' }, shown)),
      h('div', { class: 'qr', html: qrSvg(joinUrl(raw)) }),
      h('div', { class: 'how' }, `${location.host} 에서 코드를 넣거나 QR을 찍어요. 다른 친구에게 보여 주지 않아요.`));
  }));
  show(h('div', {},
    h('section', { class: 'section no-print stack cards-head' },
      h('h1', {}, fresh ? '코드 카드를 인쇄해요' : `${codes[0]?.no}번 새 코드`),
      h('p', { class: 'big-note' }, '이 화면을 닫으면 코드를 다시 볼 수 없어요.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn-primary', type: 'button', onclick: () => window.print() }, '인쇄하기'),
        h('button', { class: 'btn-ghost', type: 'button', onclick: done }, fresh ? '인쇄했어요' : '학생에게 줬어요'))),
    cards));
}

// 5) 학생 코드 관리: 번호판에서 번호를 누르면 그 번호의 할 일이 뜬다(번호마다 단추를 늘어놓지 않는다)
const blockedUntil = new Map();   // 이 화면에서 내보낸 번호만 안다(`반:번호` → 풀리는 시각). 서버에 따로 묻지 않는다
function seatsView(room, focusNo = 0) {
  topRight(h('span', { class: 'muted' }, me?.name || ''), signOutBtn());
  const until = no => { const t = blockedUntil.get(`${room.rid}:${no}`) || 0; return t > Date.now() ? t : 0; };
  const box = h('dialog', { class: 'seat-dialog', 'aria-labelledby': 'seat-dialog-title' });
  box.addEventListener('click', e => { if (e.target === box) box.close(); });   // 바깥을 누르면 닫힘. Esc 는 브라우저가 처리
  const btns = [];
  const paint = no => {
    const b = btns[no], out = until(no);
    b.replaceChildren(h('span', { class: 'seat-num' }, `${no}번`), ...(out ? [h('span', { class: 'seat-out' }, '내보냄')] : []));
  };
  const open = no => {
    const out = until(no);
    const act = (label, why, fn, cls = '') => {
      const b = h('button', { class: `seat-act ${cls}`, type: 'button' }, h('span', { class: 'seat-act-name' }, label), ' ', h('span', { class: 'seat-act-why' }, why));
      b.addEventListener('click', async () => {
        const all = [...box.querySelectorAll('button')];
        all.forEach(x => { x.disabled = true; });
        try { if (await fn() === false) return; box.close(); }
        catch (e) { box.close(); toastErr(e); }   // 알림은 창 아래에 깔리므로 창을 먼저 닫는다
        finally { all.forEach(x => { x.disabled = false; }); }
      });
      return b;
    };
    const ask = text => window.confirm(text);
    box.replaceChildren(...[
      h('h2', { id: 'seat-dialog-title' }, `${no}번`),
      out ? h('p', { class: 'small' }, `${kstText(out)}까지 들어올 수 없어요.`) : null,
      act('새 코드 만들기', '카드를 잃어버렸을 때. 학생 기록은 이어져요.', async () => {
        if (!ask(`${no}번 코드를 새로 만들까요? 옛 코드로는 더 들어올 수 없어요. 그 학생 기록은 이어집니다.`)) return false;
        const r = await api.reissueCode(room.rid, no); cardsView(room, [{ no, code: r.code }], false);
      }),
      act('다른 학생에게 넘기기', '번호 주인이 바뀌었을 때. 앞 학생 기록은 안 보여요.', async () => {
        if (!ask(`${no}번을 다른 학생에게 넘길까요? 새 학생은 앞 학생의 기록을 볼 수 없어요.`)) return false;
        const r = await api.reassignSeat(room.rid, no); blockedUntil.delete(`${room.rid}:${no}`); cardsView(room, [{ no, code: r.code }], false);
      }),
      act('다시 들어오게 하기', '내보낸 학생을 24시간 전에 풀어 줘요.', async () => {
        await api.unblockSeat(room.rid, no); blockedUntil.delete(`${room.rid}:${no}`); paint(no); toast(`${no}번이 다시 들어올 수 있어요.`);
      }),
      out ? null : act('내보내기', '바로 나가고 24시간 동안 못 들어와요.', async () => {   // 되돌리기 어려운 일이라 모양으로 구분
        if (!ask(`${no}번을 바로 내보낼까요? 이 코드로는 24시간 동안 들어올 수 없어요.`)) return false;
        const r = await api.kickSeat(room.rid, no);
        if (r.blockedUntil) blockedUntil.set(`${room.rid}:${no}`, Number(r.blockedUntil));
        paint(no); toast(`${no}번을 내보냈어요.`);
      }, 'seat-act--warn'),
      h('button', { class: 'btn-plain', type: 'button', onclick: () => box.close() }, '닫기')
    ].filter(Boolean));
    box.showModal();
  };
  for (let no = 1; no <= room.seats; no++) {
    btns[no] = h('button', { class: 'seat-pick', type: 'button', 'aria-haspopup': 'dialog', onclick: () => open(no) });
    paint(no);
  }
  show(h('section', { class: 'section stack measure' },
    h('div', { class: 'row row-between' }, h('h1', {}, `${room.name} 학생 코드`), h('button', { class: 'btn-ghost', type: 'button', onclick: () => roomsView() }, '반 목록으로')),
    h('p', {}, '번호를 누르면 할 일이 나와요.'),
    h('div', { class: 'seat-grid', role: 'group', 'aria-label': '학생 번호' }, btns.slice(1)),
    box));
  btns[focusNo]?.focus();
}

// 끝난 수업 한 장 요약과 최근 30일 돌아보기. 학생별 답은 다시 펼치지 않는다.
function lessonSummaryView(room, lid, onBack = roomsView) {
  topRight(h('span', { class: 'muted' }, me?.name || ''), signOutBtn());
  const body = h('div', { class: 'stack' }, h('p', { class: 'muted' }, '수업 결과를 모으고 있어요.'));
  show(h('section', { class: 'section stack measure lesson-summary' },
    h('div', { class: 'row row-between' }, h('h1', {}, '수업이 끝났어요'), h('button', { class: 'btn-plain', type: 'button', onclick: onBack }, '반 목록으로')),
    h('p', { class: 'muted' }, room.name), body));
  (async () => {
    try {
      const [activity, history] = await Promise.all([
        api.activity(lid), api.teacherCall('GET', `/rooms/${encodeURIComponent(room.rid)}/lessons/recent`)
      ]);
      const row = (history.lessons || []).find(x => x.lid === lid);
      const polls = activity.polls || [];
      const responses = polls.reduce((n, p) => n + Object.keys(p.answers || {}).length, 0);
      const studentsDrew = Object.values(activity.strokes || {}).filter(n => Number(n) > 0).length;
      const detail = polls.length ? polls.map((p, i) => h('li', { class: 'lesson-summary-item' },
        h('h2', {}, `질문 ${i + 1}: ${p.question}`),
        h('p', {}, `응답 ${Object.keys(p.answers || {}).length}명`))) : [h('p', { class: 'muted' }, '이번 수업에는 질문이 없었어요.')];
      if (!body.isConnected) return;
      body.replaceChildren(
        h('p', { class: 'big-note' }, row?.closedAt ? `${kstText(row.closedAt)}에 마쳤어요.` : '수업을 마쳤어요.'),
        h('div', { class: 'lesson-summary-stats', role: 'group', 'aria-label': '수업 요약' },
          h('p', {}, `질문 ${polls.length}개`), h('p', {}, `응답 ${responses}건`), h('p', {}, `그린 학생 ${studentsDrew}명`)),
        h('p', { class: 'muted small' }, '학생별 답과 별명은 이 요약에 표시하지 않아요.'),
        h('ol', { class: 'lesson-summary-list' }, ...detail),
        h('button', { class: 'btn-primary', type: 'button', onclick: () => pastLessonsView(room) }, '지난 수업 돌아보기'));
    } catch (e) { if (body.isConnected) body.replaceChildren(h('p', { class: 'error-text', role: 'alert' }, errText(e))); }
  })();
}

function pastLessonsView(room) {
  topRight(h('span', { class: 'muted' }, me?.name || ''), signOutBtn());
  const list = h('ol', { class: 'lesson-history-list' }, h('li', { class: 'muted' }, '지난 수업을 불러오는 중이에요.'));
  const back = () => roomsView();
  show(h('section', { class: 'section stack measure' },
    h('div', { class: 'row row-between' }, h('h1', {}, `${room.name} 지난 수업`), h('button', { class: 'btn-plain', type: 'button', onclick: back }, '반 목록으로')),
    h('p', { class: 'muted' }, '최근 30일 동안 끝난 수업만 보여요. 읽기 전용이에요.'), list));
  api.teacherCall('GET', `/rooms/${encodeURIComponent(room.rid)}/lessons/recent`).then(r => {
    if (!list.isConnected) return;
    list.replaceChildren(...(r.lessons || []).map(x => h('li', { class: 'lesson-history-item' },
      h('span', {}, `${kstText(x.closedAt || x.openedAt)} 수업, ${x.page}쪽까지`),
      h('button', { class: 'btn-plain', type: 'button', onclick: () => lessonSummaryView(room, x.lid, () => pastLessonsView(room)) }, '요약 보기'))));
    if (!r.lessons?.length) list.replaceChildren(h('li', { class: 'muted' }, '최근 30일 동안 끝난 수업이 없어요.'));
  }).catch(e => { if (list.isConnected) list.replaceChildren(h('li', { class: 'error-text', role: 'alert' }, errText(e))); });
}

// 6) 다음 수업 준비함(사용자 결정 U-D3-2): 수업을 열기 전에 수업 화면과 같은 방식(과목 탭, 내용 추가)으로 담아 둔다.
// 서버는 lib/prep.js, 화면은 runbar.js 준비 모드. 수업을 열면 담은 것이 그 수업으로 들어오고 준비함은 비워진다(남겨 두기 선택)
let openPrep = null;
function prepView(room) {
  topRight(h('span', { class: 'muted' }, me?.name || ''), signOutBtn());
  const keep = h('input', { type: 'checkbox', id: 'prep-keep' });
  const leave = () => { try { openPrep?.destroy(); } catch { /* 이미 정리됨 */ } openPrep = null; };
  const open = h('button', { class: 'btn-primary prep-open', type: 'button', onclick: () => { const keepPrep = keep.checked; leave(); startLesson(room, { keepPrep }); } }, '수업 열기');
  const toRooms = () => { leave(); roomsView(); };
  // 좁은 화면에서는 '반 목록으로'를 더 보기 안으로 넣는다(ui-prep.css)
  const more = h('details', { class: 'more' }, h('summary', { class: 'btn-plain' }, '더 보기'),
    h('div', { class: 'more-box' }, h('label', { class: 'check', for: 'prep-keep' }, keep, h('span', {}, '준비함 남겨 두기')),
      h('p', { class: 'muted small' }, '켜면 수업을 열어도 준비함이 그대로 남아요.'),
      h('button', { class: 'btn-plain prep-back-narrow', type: 'button', onclick: toRooms }, '반 목록으로')));
  const back = h('button', { class: 'btn-plain prep-back', type: 'button', onclick: toRooms }, '반 목록으로');
  show(h('div', { class: 'lesson prep' },
    h('div', { class: 'lesson-bar' }, h('strong', { class: 'room-name' }, `${room.name} 수업 준비`), h('div', { class: 'tabs-slot' }), back, more, open),
    h('div', { class: 'lesson-body prep-body' }, h('aside', { class: 'contents', 'aria-label': '준비한 내용' }), h('div', { class: 'lesson-center' }))), { wide: true });
  openPrep = mountRunBar({ lid: api.prepKey(room.rid), room, prep: true });
}

// 7) 수업 열기와 수업 화면 틀
async function startLesson(room, { keepPrep = false } = {}) {
  show(h('section', { class: 'section center' }, h('p', { class: 'big-note' }, '수업을 여는 중…')));
  try { localStorage.setItem(LAST_ROOM, room.rid); } catch { /* 저장 못 해도 됨 */ }
  try {
    let lid = room.liveLid;
    // 이미 진행 중이면 그 수업(409 lesson_live). 새로 열면 서버가 준비함을 그 수업으로 옮긴다
    const opened = r => { lid = r.lid; room.liveLid = lid; if (r.prep?.error) toastErr({ message: r.prep.message }); else if (r.prep?.moved) toast('준비한 내용을 가져왔어요.'); };
    if (!lid) opened(await api.openLesson(room.rid, undefined, { keepPrep }));
    let entered = await api.teacherEnterRoom(room.rid, lid);
    // 목록에는 '수업 중'이었지만 이미 끝난 수업(닫지 않고 3시간이 지남)이면 끝난 화면에 가두지 않고 새 수업을 연다(감사 2차 N1)
    if (entered.review || entered.status === 'ended') {
      await api.classSignOut();
      room.liveLid = '';
      toast('지난 수업은 저절로 닫혔어요. 새 수업을 열어요.');
      opened(await api.openLesson(room.rid, undefined, { keepPrep }));
      entered = await api.teacherEnterRoom(room.rid, lid);
      if (entered.review || entered.status === 'ended') throw new Error('새 수업을 열지 못했어요. 잠시 뒤 다시 해 주세요.');
    }
    let run = null;
    const lc = mountLesson({ role: 'teacher', room, lid, api, onExit: () => { try { run?.destroy(); } catch { /* 이미 정리됨 */ } openLesson = null; room.liveLid = ''; api.classSignOut(); lessonSummaryView(room, lid); } });
    run = mountRunBar({ lid, room });   // 초기 앱 핵심: 자료 올리기, 수업 순서, 이전과 다음, 질문 띄우기(docs/MVP.md)
    openLesson = { cleanup() { try { run?.destroy(); } catch { /* 무시 */ } lc.cleanup(); } };
  } catch (e) {
    if (isConsentErr(e)) return;   // 처리기가 이미 동의 화면을 띄웠다. 반 목록으로 덮지 않는다(감사 3차 L1)
    toastErr(e); roomsView();
  }
}

async function leaveFlow() {
  if (!window.confirm('탈퇴하면 선생님의 반, 반 자료, 학생 기록, 동의 기록이 모두 지워지고 되돌릴 수 없어요. 탈퇴할까요?')) return;
  try { await api.teacherLeave(); await api.googleSignOut(); location.href = '/'; } catch (e) { toastErr(e); }
}

function failView(e) {
  show(h('section', { class: 'section stack' }, h('h2', {}, '지금은 열 수 없어요'), h('p', { class: 'muted' }, errText(e)),
    h('div', { class: 'row' }, h('button', { class: 'btn-primary', type: 'button', onclick: () => location.reload() }, '다시 시도'))));
}
