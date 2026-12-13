// 학생 화면: 개인 코드 입장(4자리씩 끊어 표시, 붙여넣기 허용) → 처음 한 번 별명 → 수업 기다리기 또는 수업 화면.
// 막힌 코드는 풀리는 시각, 내보내지면 내보내짐 화면. 공용 기기가 기본이라 출입증은 탭을 닫으면 사라진다(api.js).
import { h, show, topRight, kstText, errText, fieldError, clearFieldError } from './ui.js';
import * as api from './api.js';
import { mountLesson } from './lesson.js';

const ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // 서버 lib/shared/util.js CODE_ABC 와 같게(0 O 1 I L 없음)
const WAIT_POLL_MS = 30000;                       // 수업이 열리기를 기다릴 때 다시 묻는 간격(감사 3차 L5: 15초는 서명 낭비)
const STUDENT_NOTICE_KEY = 'class_student_notice_version';
const STUDENT_NOTICE_VERSION = '4';
let waitTimer = null;
let inLid = '';   // 지금 붙어 있는 수업(같은 수업에 두 번 붙지 않게)

const clean = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const fmt = s => (s.length > 4 ? s.slice(0, 4) + '-' + s.slice(4) : s);

export async function startStudent({ code = '', resume = false } = {}) {
  topRight();
  const proceed = () => {
    if (resume) return resumeFlow();
    codeView(code);
    if (clean(code).length === 8) submitCode(clean(code));
  };
  let noticeVersion = '';
  try { noticeVersion = sessionStorage.getItem(STUDENT_NOTICE_KEY) || ''; } catch { /* 저장소를 쓸 수 없어도 안내는 계속 보여 준다 */ }
  if (noticeVersion === STUDENT_NOTICE_VERSION) return proceed();
  return studentDataNotice(proceed);
}

function studentDataNotice(proceed) {
  let confirmed = false;
  const confirm = () => {
    if (confirmed) return;
    confirmed = true;
    try { sessionStorage.setItem(STUDENT_NOTICE_KEY, STUDENT_NOTICE_VERSION); } catch { /* 공용기기 안내는 계속 진행 */ }
    proceed();
  };
  show(h('section', { class: 'section center' },
    h('h1', {}, '들어가기 전에 알아봐요'),
    h('p', {}, '코드와 별명을 보내면 반에서 쓰는 번호와 별명이 저장돼요.'),
    h('p', {}, '선생님은 네 번호와 별명, 접속·활동 상태, 손들기, 판서를 볼 수 있어요.'),
    h('p', {}, '1단계에서 함께 쓰는 판서는 같은 반 수업에 들어온 친구들도 볼 수 있어요.'),
    h('p', {}, '이 앱은 네 기기의 다른 앱을 살펴보지 않고, 카메라와 마이크도 사용하지 않아요.'),
    h('p', {}, '반 자료는 학년도가 끝날 때까지 보관해요. 수업 기록과 판서는 수업이 자동으로 끝나기로 한 시각에서 한 달쯤 지나면 정리를 시작해요. 선생님이 일찍 끝내면 기준 시각이 최대 3시간 달라질 수 있어요. 실제로 지워지기까지는 더 걸릴 수 있어요.'),
    h('p', {}, '이 앱은 네 채팅, 그림, 과제를 AI에게 알아서 보내지 않아요.'),
    h('p', {}, '나중에 선생님이 고르는 AI 문제 만들기 기능이 생길 수 있어요. 그때 선생님은 학생의 과제나 이름을 넣지 않아야 해요. 지금은 아직 쓸 수 없어요.'),
    h('p', {}, '진짜 이름, 이메일, 사진은 받지 않아요.'),
    h('p', {}, '문의할 곳과 보호자·학교 안내는 아직 정해지지 않았어요. 궁금한 점은 선생님께 물어봐요.'),
    h('button', { class: 'btn-primary', type: 'button', onclick: confirm }, '확인했어요')), { kid: true });
}

function codeView(prefill = '', msg = '') {
  stopWait();
  const inp = h('input', { class: 'code-input', type: 'text', inputmode: 'text', autocomplete: 'off', autocapitalize: 'characters',
    spellcheck: 'false', maxlength: '9', placeholder: 'ABCD-EFGH', 'aria-label': '내 코드 8자리' });
  inp.id = 'code-input';
  // 안내 줄: 빈칸과 자리 수 안내는 여기(조용히 읽힘), 틀린 글자는 칸 아래 오류(field-error, aria-invalid)로만 알린다
  const note = h('p', { class: 'muted', ...(msg ? { role: 'alert' } : { 'aria-live': 'polite' }) }, msg || '8자리를 넣으면 들어가기 단추가 켜져요.');
  let badShown = '';
  const go = h('button', { class: 'btn-primary', type: 'button', disabled: true }, '들어가기');
  const set = v => {
    const c = clean(v).slice(0, 8);
    const bad = [...c].find(ch => !ABC.includes(ch));
    inp.value = fmt(c);
    go.disabled = c.length !== 8 || !!bad;
    if (bad) {
      if (badShown !== bad) { badShown = bad; fieldError(inp, `'${bad}' 는 코드에 없는 글자예요. 카드를 다시 봐 주세요(숫자 0, 1 과 영어 O, I, L 은 쓰지 않아요).`); }
      note.textContent = '';
    } else {
      if (badShown) { badShown = ''; clearFieldError(inp); }
      note.textContent = !c.length ? (msg || '8자리를 넣으면 들어가기 단추가 켜져요.') : (c.length < 8 ? `${8 - c.length}자리 더 넣어 주세요.` : (msg || ''));
    }
  };
  inp.addEventListener('input', () => set(inp.value));
  inp.addEventListener('paste', e => { e.preventDefault(); set((e.clipboardData || window.clipboardData).getData('text')); });
  inp.addEventListener('keydown', e => { if (e.key === 'Enter' && !go.disabled) go.click(); });
  go.addEventListener('click', () => submitCode(clean(inp.value)));
  show(h('section', { class: 'section center' },
    h('h1', {}, '내 코드를 넣어요'),
    h('p', {}, '선생님이 나눠 준 카드의 코드 8자리를 넣거나 QR을 찍어요.'),
    inp, go, note,
    h('button', { class: 'btn-link', type: 'button', onclick: () => { location.href = '/'; } }, '처음으로')), { kid: true });
  set(prefill);
  inp.focus();
}

async function submitCode(code, nick) {
  show(h('section', { class: 'section center' }, h('p', { class: 'big-note' }, '들어가는 중…')), { kid: true });
  try {
    const r = await api.join(code, nick);
    if (r.lid) return enterLesson(r.lid);
    return waitView();
  } catch (e) {
    if (e.code === 'nick_required') return nickView(code);
    if (e.code === 'blocked') return blockedView(e.extra.until);
    if (e.code === 'code_wrong' || e.status === 404 || e.status === 400) return codeView('', '코드가 맞지 않아요. 카드를 다시 확인해요.');
    if (e.status === 429) return codeView(code, '잠시 뒤에 다시 눌러 주세요.');
    if (e.code === 'realtime_failed' && api.loadPass()) return handleOut(e);   // 입장은 됐고 실시간 연결만 실패: 다시 들어가기
    return codeView(code, errText(e));
  }
}

function nickView(code) {
  const inp = h('input', { class: 'nick-input', type: 'text', maxlength: '10', placeholder: '예: 별빛', 'aria-label': '별명' });
  const go = h('button', { class: 'btn-primary', type: 'button' }, '좋아요');
  const run = () => {
    const n = inp.value.trim();
    if (!n) return fieldError(inp, '별명을 적어 주세요.');
    clearFieldError(inp);
    submitCode(code, n);
  };
  go.addEventListener('click', run);
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') run(); });
  show(h('section', { class: 'section center' },
    h('h1', {}, '별명을 지어요'),
    h('p', {}, '친구들에게 보일 별명이에요. 진짜 이름은 쓰지 않아요.'),
    inp, go), { kid: true });
  inp.focus();
}

async function resumeFlow() {
  show(h('section', { class: 'section center' }, h('p', { class: 'big-note' }, '다시 들어가는 중…')), { kid: true });
  try {
    const r = await api.studentResume(lid => { if (lid) enterLesson(lid); });
    if (!r) return codeView();
    if (r.lid) return enterLesson(r.lid);
    return waitView();
  } catch (e) { return handleOut(e); }
}

function waitView() {
  stopWait();
  const p = api.loadPass();
  show(h('section', { class: 'section center' },
    h('h1', {}, `${p?.nick || ''} 어서 와요`),
    h('p', { class: 'big-note' }, '선생님이 수업을 열면 바로 시작돼요.'),
    h('p', { class: 'muted' }, `${p?.no || ''}번으로 들어왔어요.`),
    h('button', { class: 'btn-plain', type: 'button', onclick: leave }, '나가기')), { kid: true });
  let asking = false;
  const ask = async () => {
    if (asking || document.hidden) return;   // 화면이 안 보이면 묻지 않는다(분당 10회 제한과 서명 비용)
    asking = true;
    try { const r = await api.refresh(); if (r.lid) enterLesson(r.lid); }
    catch (e) { if (api.isKicked(e)) handleOut(e); }
    finally { asking = false; }
  };
  waitTimer = setInterval(ask, WAIT_POLL_MS);
  waitVis = () => { if (!document.hidden) ask(); };   // 다시 보이면 기다리지 않고 한 번 묻는다
  document.addEventListener('visibilitychange', waitVis);
}
let waitVis = null;
function stopWait() {
  clearInterval(waitTimer); waitTimer = null;
  if (waitVis) { document.removeEventListener('visibilitychange', waitVis); waitVis = null; }
}

async function enterLesson(lid) {
  if (lid && lid === inLid) return;
  stopWait();
  const p = api.loadPass();
  if (!p) return codeView();
  let sid = '';
  try {
    const r = await api.studentEnterLesson(lid, l => { if (l === '') endedView(); });
    if (!r.lid) return waitView();
    if (r.lid !== lid) return enterLesson(r.lid);
    sid = (await api.classClaims()).sid || '';
  } catch (e) { return handleOut(e); }
  inLid = lid;
  mountLesson({
    role: 'student', room: { rid: p.rid, name: p.roomName || '' }, lid, no: p.no, sid, api,
    onExit: async reason => {
      inLid = '';
      if (!reason) return leave();
      if (reason === 'ended') return endedView();
      // 읽기가 막힘: 내보내졌는지, 수업이 닫혔는지 서버에 물어 가른다
      try { const r = await api.refresh(); return r.lid && r.lid !== lid ? enterLesson(r.lid) : endedView(); }
      catch (e) { return handleOut(e); }
    }
  });
}

function endedView() {
  show(h('section', { class: 'section center' },
    h('h1', {}, '수업이 끝났어요'),
    h('p', {}, '수고했어요!'),
    h('div', { class: 'row' },
      h('button', { class: 'btn-primary', type: 'button', onclick: waitView }, '다음 수업 기다리기'),
      h('button', { class: 'btn-plain', type: 'button', onclick: leave }, '나가기'))), { kid: true });
}

function handleOut(e) {
  if (api.isKicked(e)) {
    api.clearPass(); api.classSignOut();
    if (e.code === 'blocked' || e.extra?.until) return blockedView(e.extra.until, true);
    return kickedView();
  }
  show(h('section', { class: 'section center' },
    h('h1', {}, '연결이 잠깐 끊겼어요'), h('p', { class: 'muted' }, errText(e)),
    h('button', { class: 'btn-primary', type: 'button', onclick: resumeFlow }, '다시 들어가기')), { kid: true });
}

function kickedView() {
  stopWait();
  show(h('section', { class: 'section center' },
    h('h1', {}, '선생님이 수업에서 내보냈어요'),
    h('p', {}, '궁금한 점은 선생님께 여쭤 보세요.'),
    h('button', { class: 'btn-plain', type: 'button', onclick: () => { location.href = '/'; } }, '처음으로')), { kid: true });
}

function blockedView(until, kicked = false) {
  stopWait();
  show(h('section', { class: 'section center' },
    h('h1', {}, kicked ? '선생님이 수업에서 내보냈어요' : '지금은 들어올 수 없어요'),
    h('p', { class: 'big-note' }, until ? `${kstText(until)}부터 다시 들어올 수 있어요.` : '24시간 동안 들어올 수 없어요.'),
    h('p', { class: 'muted' }, '궁금한 점은 선생님께 여쭤 보세요.'),
    h('button', { class: 'btn-plain', type: 'button', onclick: () => { location.href = '/'; } }, '처음으로')), { kid: true });
}

async function leave() {
  stopWait();
  api.clearPass();
  await api.classSignOut();
  location.href = '/';
}
