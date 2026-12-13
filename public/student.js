// 학생 화면: 개인 코드 입장(4자리씩 끊어 표시, 붙여넣기 허용) → 처음 한 번 별명 → 수업 기다리기 또는 수업 화면.
// 막힌 코드는 풀리는 시각, 내보내지면 내보내짐 화면. 공용 기기가 기본이라 출입증은 탭을 닫으면 사라진다(api.js).
import { h, show, topRight, kstText, errText, fieldError, clearFieldError } from './ui.js';
import * as api from './api.js';
import { mountLesson } from './lesson.js';

const ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // 서버 lib/shared/util.js CODE_ABC 와 같게(0 O 1 I L 없음)
const WAIT_POLL_MS = 30000;                       // 수업이 열리기를 기다릴 때 다시 묻는 간격(감사 3차 L5: 15초는 서명 낭비)
const HINT = '카드에 적힌 8자리예요.';
let waitTimer = null;
let waitHintTimer = null;
let inLid = '';   // 지금 붙어 있는 수업(같은 수업에 두 번 붙지 않게)
let leaveLesson = () => {};   // 지금 수업 화면(접속 신호, 구독, 질문 판)을 걷는 함수
const back = { lid: '', at: 0 };   // 막힌 수업에 저절로 다시 들어간 마지막 시각(되풀이 막기)

// ================= 끊김 판단(화면 없이 시험할 수 있게 따로 둔다) =================
const PROBE_MS = 10000;                 // 끊긴 동안에만 연결을 다시 확인하는 간격
const RETRY_S = [5, 10, 20, 30];        // 다시 들어가기를 저절로 해 보는 간격(초). 마지막 값을 되풀이한다
const BACK_GAP_MS = 60000;              // 같은 수업에 저절로 다시 들어가는 것은 1분에 한 번만
const jitter = ms => Math.random() * ms;   // 한 반이 한꺼번에 묻지 않게 흩뜨린다

// 수업 읽기가 막힌 뒤 서버에 물어본 결과로 할 일을 고른다. live: 서버가 알려 준 지금 수업(없으면 빈 글)
//   enter 들어간다(노트북을 덮었다 열어 토큰만 끝난 때 포함), ended 수업 끝, stuck 들어가자마자 또 막힘
export function afterBlocked({ lid, live, last, now }) {
  if (!live) return 'ended';
  return live === lid && last.lid === lid && now - last.at < BACK_GAP_MS ? 'stuck' : 'enter';
}
// 인터넷이 끊긴 오류인가. 파일(모듈)을 못 받은 오류는 code 가 없고 글이 영어라 끊김으로 본다
export const isNet = e => !e?.code || e.code === 'network';
// 수업이 끝난 뒤 할 일: 개인 기기 반(personalDevices)만 다음 수업을 기다리고, 공용 기기는 출입증을 지우고 코드부터(R4-05)
// 수업이 끝나도 이 기기에 저장된 출입증은 그대로 둔다(사용자 결정 U-D4, 2026-12-13: 공용 기기도 예외로 계속 쓴다). 출입증이 없을 때만 코드 화면
export const afterEnded = p => (p?.pass ? 'wait' : 'code');

// 수업 중 연결 살피기: paint('down') 끊김, paint('back') 다시 이어짐, paint('') 지움.
// 끊긴 동안에만 probe 를 부르고, 화면이 안 보이면 부르지 않는다. 서버가 오류로라도 답하면 이어진 것이다
export function createConn({ probe, paint, win = globalThis.window, doc = globalThis.document, nav = globalThis.navigator, setT = setTimeout, clearT = clearTimeout }) {
  let down = false, timer = 0, note = 0, stopped = false;
  const arm = ms => { clearT(timer); if (!stopped) timer = setT(check, ms); };
  const up = () => {
    if (!down || stopped) return;
    down = false; clearT(timer); paint('back');
    note = setT(() => paint(''), 4000);
  };
  const fail = () => {
    if (down || stopped) return;
    down = true; clearT(note); paint('down'); arm(PROBE_MS + jitter(3000));
  };
  async function check() {
    if (!down || stopped) return;
    if (doc?.hidden) return arm(PROBE_MS);
    try { await probe(); up(); } catch (e) { if (isNet(e)) arm(PROBE_MS + jitter(3000)); else up(); }
  }
  const onLine = () => { if (down) arm(jitter(2000)); };
  win?.addEventListener('offline', fail); win?.addEventListener('online', onLine);
  if (nav?.onLine === false) fail();
  return { up, fail, stop() { stopped = true; clearT(timer); clearT(note); win?.removeEventListener('offline', fail); win?.removeEventListener('online', onLine); } };
}

const clean = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const fmt = s => (s.length > 4 ? s.slice(0, 4) + '-' + s.slice(4) : s);

export async function startStudent({ code = '', resume = false } = {}) {
  topRight();
  // 같은 탭 새로 고침은 그대로 이어 들어간다. 공용 기기의 출입증은 수업이 끝나면 지워지므로(endedView) 다음 학생에게 남지 않는다(R4-05)
  if (resume) return resumeFlow();
  codeView(code);
  if (clean(code).length === 8) submitCode(clean(code));
}

function codeView(prefill = '', msg = '') {
  stopWait();
  const inp = h('input', { class: 'code-input', type: 'text', inputmode: 'text', autocomplete: 'off', autocapitalize: 'characters',
    spellcheck: 'false', maxlength: '9', placeholder: 'ABCD-EFGH', 'aria-label': '내 코드 8자리' });
  inp.id = 'code-input';
  // 안내 줄: 빈칸과 자리 수 안내는 여기(조용히 읽힘), 틀린 글자는 칸 아래 오류(field-error, aria-invalid)로만 알린다
  const note = h('p', { class: 'muted', ...(msg ? { role: 'alert' } : { 'aria-live': 'polite' }) }, msg || HINT);
  let badShown = '';
  const go = h('button', { class: 'btn-primary entry-go', type: 'button', disabled: true }, '들어가기');
  const set = v => {
    const c = clean(v).slice(0, 8);
    const bads = [...new Set([...c].filter(ch => !ABC.includes(ch)))];   // 틀린 글자를 모두(겹치면 한 번) 알린다(T02 C-T02-1)
    const bad = bads.join('');
    inp.value = fmt(c);
    go.disabled = c.length !== 8 || !!bad;
    if (bad) {
      if (badShown !== bad) { badShown = bad; fieldError(inp, `코드에 없는 글자가 있어요: ${bads.join(', ')}. 카드를 다시 봐요.`); }
      note.textContent = '';
    } else {
      if (badShown) { badShown = ''; clearFieldError(inp); }
      note.textContent = !c.length ? (msg || HINT) : (c.length < 8 ? `${8 - c.length}자리 더 넣어요.` : (c === clean(prefill) && msg) || '이제 들어가기를 눌러요.');
    }
  };
  inp.addEventListener('input', () => set(inp.value));
  inp.addEventListener('paste', e => { e.preventDefault(); set((e.clipboardData || window.clipboardData).getData('text')); });
  inp.addEventListener('keydown', e => { if (e.key === 'Enter' && !go.disabled) go.click(); });
  go.addEventListener('click', () => submitCode(clean(inp.value)));
  show(h('section', { class: 'section center entry-kid' },
    h('h1', {}, '내 코드를 넣어요'),
    note, inp, go,
    h('button', { class: 'btn-link', type: 'button', onclick: () => { location.href = '/'; } }, '처음으로')), { kid: true });
  set(prefill);
  inp.focus();
  if (msg) inp.select();   // 틀린 코드는 남겨 두고 골라 둔다: 한 글자만 고치거나, 그대로 치면 새로 쓰인다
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
    if (e.code === 'code_wrong' || e.status === 404 || e.status === 400) return codeView(code, '코드가 맞지 않아요. 카드를 보고 고쳐요.');
    if ((e.code === 'realtime_failed' || !e.code) && api.loadPass()) return handleOut(e);   // 입장은 됐고 실시간 연결만 실패: 다시 들어가기
    const msg = e.status === 429 ? '잠시 뒤에 다시 눌러 주세요.' : isNet(e) ? '인터넷이 끊겼어요. 이어지면 다시 눌러요.' : errText(e);
    return nick ? nickView(code, nick, msg) : codeView(code, msg);   // 적은 별명을 잃지 않게 그 화면으로 돌아간다
  }
}

function nickView(code, was = '', msg = '') {
  const inp = h('input', { class: 'nick-input', type: 'text', maxlength: '10', placeholder: '예: 별빛', 'aria-label': '별명' });
  const go = h('button', { class: 'btn-primary entry-go', type: 'button' }, '들어가기');
  const run = () => {
    const n = inp.value.trim();
    if (!n) return fieldError(inp, '별명을 적어 주세요.');
    clearFieldError(inp);
    submitCode(code, n);
  };
  go.addEventListener('click', run);
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') run(); });
  show(h('section', { class: 'section center entry-kid' },
    h('h1', {}, '별명을 지어요'),
    h('p', {}, '친구들도 봐요. 진짜 이름은 쓰지 않아요.'),
    inp, go,
    h('p', { class: 'muted entry-fine' }, '선생님은 내 번호와 별명, 들어와 있는지, 손들기, 그린 것, 질문에 낸 답을 볼 수 있어요. 함께 그린 것은 친구들도 봐요.')), { kid: true });
  inp.value = was;
  if (msg) fieldError(inp, msg); else inp.focus();
}

async function resumeFlow() {
  stopWait();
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
  const hint = h('p', { class: 'big-note', role: 'status' }, '수업이 열리면 저절로 시작돼요. 40초 정도 걸릴 수 있어요.');
  show(h('section', { class: 'section center' },
    h('img', { class: 'jjumi', src: '/assets/theme/jjumi-wait.svg', alt: '' }),
    h('h1', {}, `${p?.no ? p.no + '번 ' : ''}${p?.nick || '친구'}, 어서 와요`),
    hint,
    h('button', { class: 'btn-link', type: 'button', onclick: leave }, '나가기')), { kid: true });
  let asking = false, offText = '';   // offText: 끊김 안내를 보이는 동안 치워 둔 원래 글
  waitHintTimer = setTimeout(() => {
    const t = '아직 수업이 열리지 않았어요. 화면을 열어 두면 자동으로 확인해요.';
    if (waitTimer) { if (offText) offText = t; else hint.textContent = t; }
  }, 40000);
  const say = t => { if (t) { offText ||= hint.textContent; hint.textContent = t; } else if (offText) { hint.textContent = offText; offText = ''; } };
  const ask = async () => {
    if (asking || document.hidden) return;   // 화면이 안 보이면 묻지 않는다(분당 10회 제한과 서명 비용)
    asking = true;
    const my = waitTimer;
    try { const r = await api.refresh(); if (my !== waitTimer) return; say(''); if (r.lid) enterLesson(r.lid); }
    catch (e) { if (my !== waitTimer) return; if (api.isKicked(e)) handleOut(e); else if (isNet(e)) say('인터넷이 끊겼어요. 이어지면 저절로 다시 확인해요.'); }
    finally { asking = false; }
  };
  waitTimer = setInterval(ask, WAIT_POLL_MS);
  waitNet = e => { if (e.type === 'offline') say('인터넷이 끊겼어요. 이어지면 저절로 다시 확인해요.'); else netTimer = setTimeout(ask, jitter(2000)); };
  window.addEventListener('offline', waitNet); window.addEventListener('online', waitNet);
  waitVis = () => { if (!document.hidden) ask(); };   // 다시 보이면 기다리지 않고 한 번 묻는다
  document.addEventListener('visibilitychange', waitVis);
}
let waitVis = null, waitNet = null, netTimer = null;
let outGen = 0;   // 끊김 화면의 저절로 다시 들어가기를 그만두게 하는 번호
function stopWait() {
  outGen++; clearTimeout(netTimer);
  if (waitNet) { window.removeEventListener('offline', waitNet); window.removeEventListener('online', waitNet); waitNet = null; }
  clearInterval(waitTimer); waitTimer = null;
  clearTimeout(waitHintTimer); waitHintTimer = null;
  if (waitVis) { document.removeEventListener('visibilitychange', waitVis); waitVis = null; }
}

async function enterLesson(lid) {
  if (lid && lid === inLid) return;
  stopWait(); leaveLesson();
  const p = api.loadPass();
  if (!p) return codeView();
  let sid = '';
  try {
    const r = await api.studentEnterLesson(lid, l => { if (l === '') { leaveLesson(); endedView(); } });
    if (!r.lid) return waitView();
    if (r.lid !== lid) return enterLesson(r.lid);
    sid = (await api.classClaims()).sid || '';
  } catch (e) { return handleOut(e); }
  inLid = lid;
  let boxes = [], conn = null, gone = false;
  // 학생 요청이 되는지로도 끊김을 안다(무선망은 잡혔는데 인터넷이 안 되는 때는 브라우저가 알려 주지 않는다)
  const live = { ...api, studentCall: async (...a) => {
    try { const r = await api.studentCall(...a); conn?.up(); return r; }
    catch (e) { if (isNet(e)) conn?.fail(); else conn?.up(); throw e; }
  } };
  const strip = () => { if (gone) return false; gone = true; inLid = ''; leaveLesson = () => {}; conn?.stop(); for (const b of boxes) try { b.destroy(); } catch { /* 이미 정리됨 */ } return true; };
  const lesson = mountLesson({
    role: 'student', room: { rid: p.rid, name: p.roomName || '' }, lid, no: p.no, sid, api: live,
    onExit: async reason => {
      if (!strip()) return;
      if (!reason) return leave();
      if (reason === 'ended') return endedView();
      return comeBack(lid);   // 읽기가 막힘: 내보내졌는지, 수업이 닫혔는지, 토큰만 끝났는지 서버에 물어 가른다
    }
  });
  leaveLesson = () => { if (strip()) lesson.cleanup(); };
  conn = mountConn();
  // 구독이 오류로 죽으면 화면이 그 자리에서 멈춘다(저절로 되살아나지 않는다). 잠깐 뒤 다시 들어간다
  let dropping = false;
  const dropped = () => {
    if (gone || dropping) return; dropping = true;
    setTimeout(() => { if (!gone) { leaveLesson(); comeBack(lid); } }, 1000 + jitter(4000));
  };
  boxes = [mountQuestionBox({ lid, api: live, dropped }), mountQuizBox({ lid, rid: p.rid, sid, no: p.no }), mountGameBox({ lid })];
}

// 막힌 수업으로 돌아가 보기. 수업이 아직 열려 있으면 새 토큰으로 다시 들어간다(전에는 '수업이 끝났어요'로 잘못 보였다)
async function comeBack(lid) {
  show(h('section', { class: 'section center' }, h('p', { class: 'big-note' }, '다시 들어가는 중…')), { kid: true });
  const my = ++outGen;
  try {
    const r = await api.refresh();
    if (my !== outGen) return;
    const todo = afterBlocked({ lid, live: r.lid, last: back, now: Date.now() });
    if (todo === 'ended') return endedView();
    if (todo === 'stuck') return outView(null, { auto: false });
    back.lid = r.lid; back.at = Date.now();
    return enterLesson(r.lid);
  } catch (e) { if (my === outGen) handleOut(e); }
}

// 수업 화면 맨 위 막대의 빈자리에 끊김을 알린다. 자료와 판서를 가리거나 밀지 않는다
function mountConn() {
  const el = h('p', { class: 'conn-note', role: 'status' });
  document.querySelector('.lesson-bar .spacer')?.after(el);
  const TEXT = { down: '인터넷이 끊겼어요. 기다리면 이어져요.', back: '다시 이어졌어요.' };
  return createConn({ probe: () => api.studentCall('GET', '/health'), paint: k => { el.textContent = TEXT[k] || ''; el.classList.toggle('is-down', k === 'down'); } });
}

// ================= 초기 앱: 선생님이 띄운 질문에 그 자리에서 답하기(docs/MVP.md) =================
// 수업 문서의 step 이 질문이면 판서 위에 질문 판을 띄우고, 쪽으로 넘어가면 닫는다. 답하는 화면은 E 줄의 question.js.
// 선생님이 퀴즈를 띄우면 화면 전체를 퀴즈로 덮고, 끝내면 걷는다(수업 문서 quiz)
function mountQuizBox({ lid, rid, sid, no }) {
  const host = document.querySelector('.lesson');
  if (!host) return { destroy() {} };
  const box = h('section', { class: 'quiz-cover', hidden: true, 'aria-label': '퀴즈' });
  host.append(box);
  let off = null, key = '', part = null, gone = false;
  const close = () => { try { part?.destroy?.(); } catch { /* 무시 */ } part = null; key = ''; box.hidden = true; box.replaceChildren(); };
  (async () => {
    try {
      off = await api.watchDoc(`class_lessons/${lid}`, async l => {
        const q = l?.quiz, k = q ? `${q.qid}:${q.runId}` : '';
        if (k === key) return;
        close(); if (!q || gone) return;
        key = k; box.hidden = false;
        const { mountQuizPlay } = await import('./quiz-play.js');
        if (gone || key !== k) return;
        part = mountQuizPlay(box, { lid, rid, sid, no, run: q, api });
      }, () => close());
      if (gone) off?.();
    } catch { /* 수업 화면이 따로 알린다 */ }
  })();
  return { destroy() { gone = true; try { off?.(); } catch { /* 무시 */ } close(); box.remove(); } };
}

// 선생님이 퀴즈 게임을 열면(판 문서 quiz/game) 화면 전체를 게임으로 덮는다. 판이 끝나면 결과를 보다가 걷는다
function mountGameBox({ lid }) {
  const host = document.querySelector('.lesson');
  if (!host) return { destroy() {} };
  const box = h('section', { class: 'quiz-cover', hidden: true, 'aria-label': '퀴즈 게임' });
  host.append(box);
  let off = null, part = null, gone = false, endTimer = 0;
  const close = () => { clearTimeout(endTimer); try { part?.destroy?.(); } catch { /* 무시 */ } part = null; box.hidden = true; box.replaceChildren(); };
  (async () => {
    try {
      off = await api.watchDoc(`class_lessons/${lid}/quiz/game`, async g => {
        if (gone) return;
        if (!g || !g.status) return close();
        // 서버 판 상태는 ready, run, pause, end(lib/game.js)
        if (g.status === 'end') { if (part && !endTimer) endTimer = setTimeout(close, 20000); return; }
        clearTimeout(endTimer); endTimer = 0;
        if (part) return;
        box.hidden = false;
        const { mountGamePlay } = await import('./game-play.js');
        if (gone || part) return;
        part = mountGamePlay(box, { lid, api });
      }, () => close());
      if (gone) off?.();
    } catch { /* 수업 화면이 따로 알린다 */ }
  })();
  return { destroy() { gone = true; try { off?.(); } catch { /* 무시 */ } close(); box.remove(); } };
}

function mountQuestionBox({ lid, api, dropped }) {
  const host = document.querySelector('.lesson');
  if (!host) return { destroy() {} };
  const box = h('section', { class: 'question-box', hidden: true, 'aria-live': 'polite', 'aria-label': '선생님 질문' });
  host.append(box);
  let off = null, shown = '', part = null, mod = null, gone = false;
  const close = () => { try { part?.destroy?.(); } catch { /* 무시 */ } part = null; shown = ''; box.hidden = true; box.replaceChildren(); };
  const open = async step => {
    const key = step.pid;   // 서버가 질문을 낸 뒤에야 pid 가 생긴다. 그 전에는 기다린다
    if (!key || key === shown) return;
    close(); shown = key;
    box.hidden = false;
    box.append(h('p', { class: 'big-note' }, '선생님이 질문했어요'));
    const slot = h('div', { class: 'stack' });
    box.append(slot);
    try { mod = mod || await import('./question.js'); } catch { mod = null; }
    if (gone || shown !== key) return;
    const mount = mod && mod.mountQuestion;
    if (typeof mount !== 'function') { slot.append(h('p', { class: 'muted' }, '질문 화면을 준비하고 있어요. 선생님 화면을 봐 주세요.')); return; }
    try { part = mount(slot, { lid, pid: step.pid, api }) || null; }
    catch (e) { slot.append(h('p', { class: 'muted' }, errText(e))); }
  };
  (async () => {
    try {
      off = await api.watchDoc(`class_lessons/${lid}`, l => {
        const st = l?.step;
        if (st && st.kind === 'question') open(st); else close();
      }, (e, kind) => { if (kind === 'other') dropped(); else close(); });
      if (gone) off?.();
    } catch { /* 수업 화면이 따로 알린다 */ }
  })();
  return { destroy() { gone = true; try { off?.(); } catch { /* 무시 */ } close(); box.remove(); } };
}

function endedView() {
  stopWait();
  // 공용 기기: 앞 학생의 출입증이 다음 학생에게 남지 않게 여기서 지운다. 다음 수업은 개인 코드를 넣어 들어온다(R4-05)
  const keep = afterEnded(api.loadPass()) === 'wait';
  if (!keep) { api.clearPass(); api.classSignOut(); }
  show(h('section', { class: 'section center' },
    h('img', { class: 'jjumi', src: '/assets/theme/jjumi-done.svg', alt: '' }),
    h('h1', {}, '수업이 끝났어요'),
    h('p', {}, keep ? '수고했어요!' : '수고했어요! 다음 수업에는 내 코드를 넣어 들어와요.'),
    h('div', { class: 'row' },
      keep ? h('button', { class: 'btn-primary', type: 'button', onclick: waitView }, '다음 수업 기다리기')
        : h('button', { class: 'btn-primary', type: 'button', onclick: () => codeView() }, '내 코드 넣기'),
      h('button', { class: 'btn-plain', type: 'button', onclick: leave }, '나가기'))), { kid: true });
}

function handleOut(e) {
  if (api.isKicked(e)) {
    api.clearPass(); api.classSignOut();
    if (e.code === 'blocked' || e.extra?.until) return blockedView(e.extra.until, true);
    // 내보내면 서버가 blocked 로 알려 준다. 여기는 코드가 새로 뽑혔거나 출입증이 끝난 때라 내보냈다고 하지 않는다
    return codeView('', '코드를 다시 넣어 주세요. 안 되면 선생님께 말해요.');
  }
  return outView(e);
}

// 끊김 화면: 이어지면 저절로 다시 들어간다. 누를 것은 '다시 들어가기' 하나면 된다
function outView(e, { auto = true } = {}) {
  stopWait();
  const my = outGen;
  show(h('section', { class: 'section center' },
    h('img', { class: 'jjumi', src: '/assets/theme/jjumi-oops.svg', alt: '' }),
    h('h1', {}, '연결이 잠깐 끊겼어요'),
    h('p', { class: 'big-note', role: 'status' }, auto ? '이어지면 저절로 다시 들어가요.' : '다시 들어가기를 눌러 주세요. 또 이러면 선생님께 말해요.'),
    h('div', { class: 'row out-acts' },
      h('button', { class: 'btn-primary', type: 'button', onclick: resumeFlow }, '다시 들어가기'),
      h('button', { class: 'btn-plain', type: 'button', onclick: () => { if (window.confirm('코드를 처음부터 다시 넣을까요? 코드 카드가 있어야 해요.')) { stopWait(); api.clearPass(); api.classSignOut(); codeView(); } } }, '코드 다시 넣기'))), { kid: true });
  if (!auto) return;
  let n = 0;
  const wait = () => RETRY_S[Math.min(n++, RETRY_S.length - 1)] * 1000 + jitter(3000);
  let trying = false;
  const run = async () => {
    if (my !== outGen || trying) return;
    if (document.hidden) { netTimer = setTimeout(run, 10000); return; }
    trying = true; clearTimeout(netTimer);
    try {
      const r = await api.studentResume(lid => { if (lid) enterLesson(lid); });
      if (my !== outGen) return;
      if (!r) return codeView();
      return r.lid ? enterLesson(r.lid) : waitView();
    } catch (err) {
      if (my !== outGen) return;
      if (api.isKicked(err)) return handleOut(err);
      netTimer = setTimeout(run, wait());
    } finally { trying = false; }
  };
  netTimer = setTimeout(run, wait());
  waitNet = ev => { if (ev.type === 'online') { clearTimeout(netTimer); netTimer = setTimeout(run, jitter(2000)); } };
  window.addEventListener('online', waitNet);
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
