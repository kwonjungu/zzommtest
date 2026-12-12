// 교사 화면: 동의 → 구글 로그인 → 화면 이름 → 내 반 목록 → 반 만들기와 코드 카드 인쇄 → 수업 열기 → 수업 화면 틀.
import { h, show, toast, topRight, kstText, errText, fieldError, clearFieldError, focusView } from './ui.js';
import * as api from './api.js';
import { consentView, CONSENT_VER } from './consent.js';
import { qrSvg, joinUrl } from './qr.js';
import { mountLesson } from './lesson.js';
import { resultHtml } from './polls.js';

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
    if (!name) return fieldError(inp, '화면 이름을 적어 주세요.');
    clearFieldError(inp);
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
  show(h('section', { class: 'section stack narrow' },
    h('p', { class: 'muted small' }, '마지막 단계예요'),
    h('h1', {}, '화면 이름'),
    h('p', {}, '학생에게 보일 이름이에요. 실명이 아니어도 됩니다.'),
    h('div', { class: 'field' }, h('label', {}, '화면 이름'), inp),
    h('div', { class: 'row' }, save)));
  inp.focus();
}

function signOutBtn() {
  return h('button', { class: 'btn-link', type: 'button', onclick: async () => { await api.googleSignOut(); location.href = '/'; } }, '로그아웃');
}

// 3) 내 반 목록
// 반이 없으면 '첫 반 만들기'가 화면의 주인공이고, 반이 있으면 목록이 주인공이며 만들기는 단추 뒤에 접어 둔다.
// 반 카드의 주 단추는 '수업 열기' 하나(설계서 1-3: 수업 중 교사가 할 일은 수업 열기 단추 한 번).
function roomsView({ openForm = false } = {}) {
  topRight(h('span', { class: 'muted' }, me?.name || ''), signOutBtn());
  const used = rooms.reduce((n, r) => n + (Number(r.seats) || 0), 0);
  const left = MAX_STUDENTS - used;
  const leave = h('section', { class: 'section' }, h('button', { class: 'btn-link small', type: 'button', onclick: leaveFlow }, '탈퇴(반과 반 자료, 동의 기록을 모두 지웁니다)'));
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
      h('th', { scope: 'row' }, `${no}번`),
      h('td', { class: 'actions' },
        act('코드 새로 뽑기', async () => {
          if (!window.confirm(`${no}번 코드를 새로 뽑을까요? 옛 코드로는 더 들어올 수 없어요. 그 학생 기록은 이어집니다.`)) return;
          try { const r = await api.reissueCode(room.rid, no); cardsView(room, [{ no, code: r.code }], false); } catch (e) { toast(errText(e)); }
        }),
        act('다른 학생에게 넘기기', async () => {
          if (!window.confirm(`${no}번을 다른 학생에게 넘길까요? 새 학생은 앞 학생의 기록을 볼 수 없어요.`)) return;
          try { const r = await api.reassignSeat(room.rid, no); cardsView(room, [{ no, code: r.code }], false); } catch (e) { toast(errText(e)); }
        }),
        act('내보내기', async () => {   // 되돌리기 어려운 일이라 btn-warn(모양으로 구분)
          if (!window.confirm(`${no}번을 바로 내보낼까요? 이 코드로는 24시간 동안 들어올 수 없어요.`)) return;
          try { const r = await api.kickSeat(room.rid, no); toast(`${no}번을 내보냈어요. ${r.blockedUntil ? kstText(r.blockedUntil) + '까지 막힘' : ''}`); } catch (e) { toast(errText(e)); }
        }, 'btn-warn'),
        act('막힘 풀기', async () => {
          try { await api.unblockSeat(room.rid, no); toast(`${no}번 막힘을 풀었어요.`); } catch (e) { toast(errText(e)); }
        }))));
  }
  show(h('section', { class: 'section stack' },
    h('div', { class: 'row row-between' }, h('h1', {}, `${room.name} 학생 코드`), h('button', { class: 'btn-ghost', type: 'button', onclick: () => roomsView() }, '반 목록')),
    h('p', { class: 'muted small' }, '코드를 잃어버렸으면 그 번호만 새로 뽑아요. 학생 기록은 그대로 이어집니다.'),
    h('table', { class: 'plain seats-table' },
      h('caption', { class: 'sr-only' }, `${room.name} 학생 번호별 코드 관리`),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '번호'), h('th', { scope: 'col' }, '할 일'))),
      h('tbody', {}, rows))));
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
    let run = null;
    const lc = mountLesson({ role: 'teacher', room, lid, api, onExit: () => { try { run?.destroy(); } catch { /* 이미 정리됨 */ } openLesson = null; room.liveLid = ''; api.classSignOut(); roomsView(); } });
    run = mountRunBar({ lid });   // 초기 앱 핵심: 자료 올리기, 수업 순서, 이전과 다음, 질문 띄우기(docs/MVP.md)
    openLesson = { cleanup() { try { run?.destroy(); } catch { /* 무시 */ } lc.cleanup(); } };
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

// ================= 초기 앱: 수업 진행 막대(자료 중심 수업, docs/MVP.md, MVP-CONTRACT.md) =================
// 수업 화면(lesson.js, D 줄 몫)의 위 막대 아래에 진행 막대를 하나 더 붙인다. 수업 문서(step, stepVer)는 듣고, 수업 순서(교사만)는 서버에서 받는다.

function mountRunBar({ lid }) {
  const host = document.querySelector('.lesson');
  if (!host) return { destroy() {} };
  let lesson = null, plan = { items: [], ver: 0 };
  const offs = [];
  const where = h('span', { class: 'run-where', 'aria-live': 'polite' }, '아직 자료가 없어요');
  const prev = h('button', { class: 'btn-plain run-btn', type: 'button', disabled: true }, '◀ 이전');
  const next = h('button', { class: 'btn-primary run-btn', type: 'button', disabled: true }, '다음 ▶');
  const upload = h('button', { class: 'btn-plain', type: 'button' }, '문서 넣기');
  const order = h('button', { class: 'btn-plain', type: 'button' }, '수업 순서');
  const ask = h('button', { class: 'btn-plain', type: 'button' }, '지금 질문하기');
  const bar = h('div', { class: 'run-bar', role: 'toolbar', 'aria-label': '수업 진행' }, prev, where, next, h('span', { class: 'spacer' }), upload, order, ask);
  const panel = h('section', { class: 'run-panel', hidden: true, 'aria-label': '수업 준비' });
  const head = host.querySelector('.lesson-bar');
  const qbox = h('section', { class: 'run-panel run-question', hidden: true, 'aria-label': '지금 질문' });
  // 문서 탭: 올린 문서를 이름으로 왔다 갔다 한다. 지금 문서를 한 번 더 누르면 쪽 목록이 열린다
  const tabs = h('div', { class: 'doc-tabs', hidden: true, role: 'toolbar', 'aria-label': '문서' });
  const strip = h('div', { class: 'doc-strip', hidden: true, role: 'toolbar', 'aria-label': '쪽 바로 가기' });
  if (head) head.after(bar, tabs, strip, qbox, panel); else host.prepend(bar, tabs, strip, qbox, panel);

  const idx = () => plan.items.findIndex(it => it.id === lesson?.step?.id);
  // ---- 문서 묶음: 쪽은 assetId 로, 질문은 바로 앞 쪽의 문서에 딸린 것으로 본다 ----
  const names = new Map();   // assetId → 문서 이름
  const LAST = `class_last:${lid}`;
  let last = {};             // assetId → 그 문서에서 마지막으로 보던 항목 id(새로 고쳐도 남게 이 기기에 저장)
  try { last = JSON.parse(sessionStorage.getItem(LAST) || '{}') || {}; } catch { /* 처음부터 */ }
  const docs = () => {
    const out = new Map();
    for (const it of plan.items) if (it.kind === 'page') { if (!out.has(it.assetId)) out.set(it.assetId, []); out.get(it.assetId).push(it); }
    return out;
  };
  const docOf = i => { for (let k = i; k >= 0; k--) if (plan.items[k].kind === 'page') return plan.items[k].assetId; return ''; };
  const docName = id => names.get(id) || '문서';
  const pageLabel = it => `${docName(it.assetId)} ${(docs().get(it.assetId) || []).indexOf(it) + 1}쪽`;
  let stripOpen = false;

  const refresh = () => {
    const i = idx(), n = plan.items.length, it = plan.items[i];
    prev.disabled = !(i > 0);
    next.disabled = !(n && i < n - 1);
    if (!n) where.textContent = '아직 자료가 없어요. 「문서 넣기」를 눌러요.';
    else if (i < 0) where.textContent = `준비됐어요. ${n}단계`;
    else if (it.kind === 'question') where.textContent = '질문';
    else { const ps = docs().get(it.assetId); where.textContent = `${ps.indexOf(it) + 1} / ${ps.length}쪽`; }
    const to = plan.items[i + 1];
    next.textContent = i < 0 && n ? '수업 시작 ▶' : to?.kind === 'question' ? '다음 질문 ▶' : it && to && docOf(i) !== to.assetId ? '다음 문서 ▶' : '다음 ▶';
    if (i < 0 && n) next.disabled = false;
    if (it?.kind === 'page' && last[it.assetId] !== it.id) { last[it.assetId] = it.id; try { sessionStorage.setItem(LAST, JSON.stringify(last)); } catch { /* 무시 */ } }
    drawTabs();
  };
  let drawn = '';
  function drawTabs() {
    const ds = docs(), i = idx(), cur = i < 0 ? '' : docOf(i), curId = plan.items[i]?.id || '';
    const key = JSON.stringify([plan.ver, [...names], cur, curId, stripOpen]);
    if (key === drawn) return;   // 같은 모양이면 다시 그리지 않는다(누르는 중 초점이 사라지지 않게)
    drawn = key;
    tabs.hidden = !ds.size;
    tabs.replaceChildren(...[...ds].map(([id, ps]) => h('button', { class: 'doc-tab', type: 'button', title: docName(id), 'aria-pressed': String(id === cur), ...(id === cur ? { 'aria-expanded': String(stripOpen) } : {}),
      onclick: () => { if (id === cur) { stripOpen = !stripOpen; drawTabs(); } else openDoc(id); } },
      h('span', { class: 'doc-name' }, docName(id)), h('span', { class: 'doc-count' }, id === cur ? (stripOpen ? '쪽 접기 ▴' : '쪽 보기 ▾') : `${ps.length}쪽`))));
    const ps = ds.get(cur) || [];
    strip.hidden = !stripOpen || !ps.length;
    if (strip.hidden) { strip.replaceChildren(); return; }
    strip.replaceChildren(...ps.map((it, k) => {
      const pic = h('span', { class: 'plan-thumb', 'aria-hidden': 'true' }, String(k + 1));
      loadThumb(it.pageNo, pic);
      return h('button', { class: 'doc-page', type: 'button', 'aria-label': `${k + 1}쪽으로 가기`, ...(it.id === curId ? { 'aria-current': 'true' } : {}), onclick: () => jump(it.id) }, pic, h('span', {}, `${k + 1}`));
    }));
    strip.querySelector('[aria-current]')?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
  }
  // 문서를 바꾸면 그 문서에서 마지막으로 보던 쪽으로(처음이면 첫 쪽)
  function openDoc(id) { const ps = docs().get(id) || []; const to = ps.find(x => x.id === last[id]) || ps[0]; if (to) jump(to.id); }
  async function jump(id) {
    if (busy || id === lesson?.step?.id) return;
    busy = true;
    try { await api.step(lid, id, lesson?.stepVer || 0); }
    catch (e) { toast(e.code === 'stale_step' ? '화면이 바뀌었어요. 한 번 더 눌러 주세요.' : errText(e)); }
    finally { busy = false; refresh(); }
  }
  let busy = false;
  const go = async delta => {
    if (busy) return;
    const i = idx(), target = plan.items[i < 0 ? 0 : i + delta];
    if (!target) return;
    prev.disabled = next.disabled = true;
    await jump(target.id);
  };
  prev.addEventListener('click', () => go(-1));
  next.addEventListener('click', () => go(1));
  upload.addEventListener('click', () => openUploadPanel());
  order.addEventListener('click', () => openPlanPanel());
  ask.addEventListener('click', () => openQuickQuestion());

  (async () => {
    try { offs.push(await api.watchDoc(`class_lessons/${lid}`, l => { lesson = l; refresh(); showQuestion(); }, () => {})); } catch { /* 수업 화면이 따로 알린다 */ }
    await loadPlan();
  })();

  // 순서와 준비한 질문은 교사만 바꾸므로 구독하지 않고 서버에서 받는다(바꾼 뒤 응답으로 갱신)
  const qtext = new Map();   // qid → 질문 글(순서 목록 이름)
  function setPlan(p) {
    plan = p && Array.isArray(p.items) ? p : { items: [], ver: 0 };
    refresh();
    if (!panel.hidden && panel.dataset.kind === 'plan') renderPlan();
  }
  async function loadPlan() {
    try {
      const [p, d] = await Promise.all([api.planGet(lid), api.drafts(lid)]);
      for (const x of d.drafts || []) qtext.set(x.qid, x.question);
      for (const a of p.assets || []) names.set(a.id, a.name);
      setPlan(p.plan);
    } catch (e) { toast(errText(e)); }
  }
  // 순서 편집. 다른 창에서 먼저 바꿨으면(409) 최신 순서를 받아 한 번 더
  async function editPlan(op) {
    for (let k = 0; ; k++) {
      try { const r = await api.planEdit(lid, { ...op, baseVer: plan.ver || 0 }); setPlan(r.plan); return r.plan; }
      catch (e) { if (e.code !== 'stale_plan' || k) throw e; await loadPlan(); }
    }
  }

  // ---- 지금 질문: 답 모으기, 마감, 결과 공개(교사만 보는 판) ----
  let qpid = '', qoff = null, qtimer = null, poll = null, tally = null;
  const picked = new Set();   // 짧은 답에서 공개할 것
  function stopQuestion() {
    clearInterval(qtimer); qtimer = null;
    try { qoff?.(); } catch { /* 무시 */ }
    qoff = null; qpid = ''; poll = null; tally = null; picked.clear();
    qbox.hidden = true; qbox.replaceChildren();
  }
  function showQuestion() {
    const st = lesson?.step;
    const pid = st?.kind === 'question' ? st.pid : '';
    if (!pid) { if (qpid) stopQuestion(); return; }
    if (pid === qpid) return;
    stopQuestion(); qpid = pid; qbox.hidden = false;
    api.watchDoc(`class_lessons/${lid}/polls/${pid}`, d => { if (qpid !== pid || !d) return; poll = d; drawQuestion(); loadTally(); }, () => {})
      .then(f => { if (qpid === pid) qoff = f; else f?.(); }).catch(e => toast(errText(e)));
    qtimer = setInterval(() => { if (!document.hidden && poll?.status === 'open') loadTally(); }, 3000);
  }
  async function loadTally() {
    const pid = qpid;
    if (!pid || poll?.shown) return;
    try { const t = await api.pollTally(lid, pid); if (pid === qpid) { tally = t; drawQuestion(); } } catch { /* 다음 번에 다시 */ }
  }
  function drawQuestion() {
    if (!poll) return;
    const pid = qpid, act = (fn, msg) => async ev => {
      ev.currentTarget.disabled = true;
      try { await fn(); if (msg) toast(msg); } catch (e) { toast(errText(e)); drawQuestion(); }
    };
    const body = h('div', { class: 'run-tally' });
    const res = poll.shown ? poll.result : tally;
    if (poll.kind === 'short' && !poll.shown) {
      body.append(h('p', { class: 'muted small' }, `${tally?.total || 0}명이 답했어요. 학생에게 보여 줄 답을 골라 주세요.`),
        h('div', { class: 'run-picks' }, (tally?.answers || []).map(a => {
          const c = h('input', { type: 'checkbox' }); c.checked = picked.has(a.text);
          c.addEventListener('change', () => { if (c.checked) picked.add(a.text); else picked.delete(a.text); });
          return h('label', { class: 'check' }, c, ` ${a.text} (${a.count}명)`);
        })));
    } else if (res) body.innerHTML = resultHtml({ ...poll, result: res });   // resultHtml 이 글을 모두 이스케이프한다
    qbox.replaceChildren(
      h('div', { class: 'row-between' }, h('h2', {}, poll.question), h('span', { class: 'live-tag' }, poll.shown ? '결과 공개함' : poll.status === 'open' ? '답 받는 중' : '마감')),
      body,
      poll.shown ? '' : h('div', { class: 'row' },
        poll.status === 'open' ? h('button', { class: 'btn-plain', type: 'button', onclick: act(() => api.pollClose(lid, pid), '답을 그만 받아요.') }, '그만 받기') : '',
        h('button', { class: 'btn-primary', type: 'button', onclick: act(() => api.pollReveal(lid, pid, [...picked]), '학생 화면에 결과를 보여 줬어요.') }, '결과 보여 주기')));
  }

  // ---- 판 열고 닫기 ----
  function openPanel(kind, title, ...kids) {
    panel.dataset.kind = kind;
    panel.replaceChildren(h('div', { class: 'row-between' }, h('h2', { tabindex: '-1' }, title),
      h('button', { class: 'btn-plain', type: 'button', onclick: closePanel }, '닫기')), ...kids);
    panel.hidden = false;
    focusView(panel);
  }
  let closeUpload = null;   // 변환 중에 닫으면 멈춘다
  function closePanel() { try { closeUpload?.(); } catch { /* 이미 정리됨 */ } closeUpload = null; panel.hidden = true; panel.replaceChildren(); delete panel.dataset.kind; }

  // ---- 자료 올리기(A 줄의 material-upload.js) ----
  async function openUploadPanel() {
    const slot = h('div', { class: 'stack' }, h('p', { class: 'muted' }, '불러오는 중…'));
    openPanel('upload', '문서 넣기',
      h('p', { class: 'small muted' }, 'PDF, 사진, PPT, 한/글 파일을 고르면 선생님 컴퓨터에서 쪽 그림으로 바꿔 올려요. 원본 파일은 올리지 않아요. 학생 이름이나 얼굴이 보이는 쪽은 빼거나 가려 주세요.'),
      slot);
    let mod = null;
    try { mod = await import('./material-upload.js'); } catch { /* 아직 없음 */ }
    const mount = mod && mod.mountMaterialUpload;
    if (typeof mount !== 'function') { slot.replaceChildren(h('p', { class: 'muted' }, '자료 올리기는 아직 준비 중이에요.')); return; }
    slot.replaceChildren();
    try {
      closeUpload = mount(slot, {
        lid, api,
        onDone: async asset => {
          try {
            names.set(asset.assetId, asset.name);
            const before = plan.items.length;
            const p = await editPlan({ op: 'add_pages', assetId: asset.assetId, pages: Array.from({ length: asset.pages }, (_, i) => i + 1) });
            if (!asset.left) closePanel();   // 고른 파일이 더 있으면 이어서 올린다
            // 첫 자료면 바로 첫 쪽을 띄운다(교사가 누를 일을 줄인다, 설계서 1-3)
            if (!lesson?.step && p.items[before]) await api.step(lid, p.items[before].id, lesson?.stepVer || 0);
            toast(docs().size > 1 ? '문서를 넣었어요. 위의 문서 이름을 누르면 바로 넘어가요.' : '문서를 넣었어요. 「다음」으로 넘기세요.');
          }
          catch (e) { toast(errText(e)); }
        }
      });
    } catch (e) { slot.replaceChildren(h('p', { class: 'muted' }, errText(e))); }
  }

  // ---- 수업 순서: 쪽 미리보기 목록, 질문 끼워 넣기, 옮기기, 빼기 ----
  const thumbs = new Map();   // pageNo → 미리보기 주소(blob)
  function openPlanPanel() { openPanel('plan', '수업 순서', h('div', { class: 'plan-docs row' }), h('div', { class: 'plan-list' })); renderPlan(); }
  function renderPlan() {
    const list = panel.querySelector('.plan-list');
    if (!list) return;
    if (!plan.items.length) { list.replaceChildren(h('p', { class: 'muted' }, '아직 자료가 없어요. 먼저 「문서 넣기」를 해 주세요.')); return; }
    const cur = lesson?.step?.id;
    panel.querySelector('.plan-docs')?.replaceChildren(...[...docs()].map(([id, ps]) => h('button', { class: 'btn-plain', type: 'button', onclick: () => {
      if (window.confirm(`「${docName(id)}」 ${ps.length}쪽을 모두 뺄까요?`)) edit({ op: 'remove_asset', assetId: id });
    } }, `「${docName(id)}」 통째로 빼기`)));
    list.replaceChildren(h('ol', { class: 'plan-items' }, plan.items.map((it, i) => {
      const pic = h('div', { class: 'plan-thumb', 'aria-hidden': 'true' }, it.kind === 'question' ? '?' : '');
      if (it.kind === 'page') loadThumb(it.pageNo, pic);
      const label = it.kind === 'question' ? `질문${qtext.has(it.qid) ? ': ' + qtext.get(it.qid) : ''}` : pageLabel(it);
      return h('li', { class: 'plan-item' + (it.id === cur ? ' plan-item--now' : '') },
        pic,
        h('span', { class: 'plan-label' }, label, it.id === cur ? h('span', { class: 'live-tag' }, '지금') : ''),
        h('span', { class: 'plan-actions' },
          h('button', { class: 'btn-plain', type: 'button', disabled: i === 0, 'aria-label': `${label} 위로`, onclick: () => edit({ op: 'move', id: it.id, to: i - 1 }) }, '▲'),
          h('button', { class: 'btn-plain', type: 'button', disabled: i === plan.items.length - 1, 'aria-label': `${label} 아래로`, onclick: () => edit({ op: 'move', id: it.id, to: i + 1 }) }, '▼'),
          h('button', { class: 'btn-plain', type: 'button', onclick: () => questionForm(it.id) }, '뒤에 질문'),
          h('button', { class: 'btn-plain', type: 'button', onclick: () => go2(it.id) }, '여기로'),
          h('button', { class: 'btn-warn', type: 'button', disabled: it.id === cur, 'aria-label': `${label} 빼기`, onclick: () => { if (window.confirm(`${label}을(를) 순서에서 뺄까요?`)) edit({ op: 'remove', id: it.id }); } }, '빼기')));
    })));
  }
  async function loadThumb(pageNo, el) {
    if (thumbs.has(pageNo)) { el.replaceChildren(h('img', { src: thumbs.get(pageNo), alt: '' })); return; }
    try { const url = await api.pageImage(lid, pageNo, { thumb: true }); thumbs.set(pageNo, url); el.replaceChildren(h('img', { src: url, alt: '' })); } catch { /* 숫자만 둔다 */ }
  }
  async function edit(op) { try { await editPlan(op); } catch (e) { toast(errText(e)); } }
  async function go2(id) { try { await api.step(lid, id, lesson?.stepVer || 0); renderPlan(); } catch (e) { toast(errText(e)); } }

  // ---- 질문 만들기(투표, OX, 짧은 답). 채점 퀴즈는 초기 앱 밖 ----
  function questionForm(afterId, { now = false } = {}) {
    const text = h('input', { class: 'poll-input', type: 'text', maxlength: '80', placeholder: '예: 오늘 배운 것 중 가장 어려운 것은?', 'aria-label': '질문' });
    const kind = h('select', { 'aria-label': '답하는 방법' },
      h('option', { value: 'choice' }, '보기 고르기'), h('option', { value: 'ox' }, 'O, X'), h('option', { value: 'short' }, '짧은 글'));
    const opts = h('input', { class: 'poll-input', type: 'text', placeholder: '보기를 쉼표로 나눠 적어요(2~6개). 예: 사과, 배, 귤', 'aria-label': '보기' });
    const optRow = h('label', { class: 'field' }, '보기', opts);
    kind.addEventListener('change', () => { optRow.hidden = kind.value !== 'choice'; });
    const save = h('button', { class: 'btn-primary', type: 'button' }, now ? '지금 띄우기' : '순서에 넣기');
    save.addEventListener('click', async () => {
      clearFieldError(text);
      const q = text.value.trim();
      if (!q) return fieldError(text, '질문을 적어 주세요.');
      const options = kind.value === 'choice' ? opts.value.split(',').map(x => x.trim()).filter(Boolean) : [];
      if (kind.value === 'choice' && (options.length < 2 || options.length > 6)) return fieldError(opts, '보기는 2개에서 6개까지 적어요.');
      save.disabled = true;
      try {
        const d = await api.draft(lid, { kind: kind.value, text: q, options });
        qtext.set(d.qid, q);
        const ai = plan.items.findIndex(x => x.id === afterId);
        const p = await editPlan({ op: 'add_question', qid: d.qid, ...(ai >= 0 ? { at: ai + 1 } : {}) });
        if (now) {
          closePanel();
          await api.step(lid, p.items.find(x => x.qid === d.qid).id, lesson?.stepVer || 0);
        } else { toast('질문을 넣었어요.'); openPlanPanel(); }
      } catch (e) { toast(errText(e)); save.disabled = false; }
    });
    optRow.hidden = false;
    openPanel('question', now ? '지금 질문하기' : '질문 끼워 넣기',
      h('label', { class: 'field' }, '질문', text), h('label', { class: 'field' }, '답하는 방법', kind), optRow,
      h('div', { class: 'row' }, save));
  }
  function openQuickQuestion() { questionForm(lesson?.step?.id || (plan.items.at(-1)?.id ?? ''), { now: true }); }

  return {
    destroy() {
      stopQuestion(); try { closeUpload?.(); } catch { /* 이미 정리됨 */ }
      for (const off of offs) try { off?.(); } catch { /* 무시 */ }
      for (const u of thumbs.values()) try { URL.revokeObjectURL(u); } catch { /* 무시 */ }
      bar.remove(); tabs.remove(); strip.remove(); qbox.remove(); panel.remove();
    }
  };
}
