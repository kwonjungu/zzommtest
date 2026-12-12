// 과제와 피드백 화면 모듈(설계서 7-3, 서버 lib/tasks.js). 교사용과 학생용 두 갈래를 내보낸다.
// 공통 파일(app.js, teacher.js, student.js, lesson.js)에 붙이는 일은 통합 담당이 한다(docs/advisor/rounds/T1-I.md).
//   mountTeacherTasks(el, { rid })                 → 정리 함수
//   mountStudentTasks(el, { rid, sid, drawing })   → 정리 함수. drawing() 은 지금 그림 쪽 { lid, page } 를 돌려준다(없으면 null)
// 읽기는 Firestore 구독(class 이름 앱의 반 토큰), 쓰기는 /api. 글자는 모두 textContent 로 넣는다(별명, 제출 글은 사람이 쓴 글).
import * as api from './api.js';
import { h, toast } from './ui.js';
import { shapePoints } from './shapes.js';

const STAMPS = [
  { id: 'great', label: '참 잘했어요' },
  { id: 'good', label: '잘했어요' },
  { id: 'try', label: '다시 해 봐요' }
];
const stampLabel = id => (STAMPS.find(s => s.id === id) || {}).label || '';
const enc = encodeURIComponent;
const fmt = ms => {
  if (!ms) return '';
  const d = new Date(ms);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const errText = e => (e && e.message) || '잠시 뒤에 다시 해 주세요.';

// 다시 그리기 전에 입력 칸 초점과 값을 기억해 두었다가 되살린다(구독이 화면을 다시 그려도 쓰던 글이 날아가지 않게)
function keepInputs(root, draw) {
  const act = document.activeElement;
  const key = act && root.contains(act) ? act.dataset.key : null;
  const vals = {};
  root.querySelectorAll('[data-key]').forEach(n => { if ('value' in n) vals[n.dataset.key] = n.value; });
  draw();
  root.querySelectorAll('[data-key]').forEach(n => { if (vals[n.dataset.key] !== undefined && 'value' in n) n.value = vals[n.dataset.key]; });
  if (key) root.querySelector(`[data-key="${key}"]`)?.focus();
}

// 그림 제출 사본을 작은 SVG 로 그린다(교사가 제출을 훑어볼 때).
// 판서 좌표는 가로와 세로 모두 쪽의 0~1 비율이다(public/draw.js). 쪽 비율(높이/너비 0.75)로 세로만 줄여 그려야 아래쪽이 잘리지 않는다.
// 도형 꼭짓점은 판서와 같은 shapePoints 로 계산해 삼각형, 정다각형, 회전도 판서와 똑같이 보인다(T02 C-T02-5).
export const PAGE_ASPECT = 0.75;
export function drawingSvg(drawing, size = 160, aspect = PAGE_ASPECT) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 1 ${aspect}`);
  svg.setAttribute('width', String(size)); svg.setAttribute('height', String(Math.round(size * aspect)));
  svg.setAttribute('class', 'task-thumb'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', '제출한 그림');
  const pt = ([x, y]) => `${x},${y * aspect}`;
  for (const s of drawing?.strokes || []) {
    for (const el of strokeEls(NS, s, aspect, pt)) {
      el.setAttribute('stroke', s.color || '#1d1d1f'); el.setAttribute('stroke-width', String(s.w || 0.004));
      el.setAttribute('stroke-linecap', 'round'); el.setAttribute('stroke-linejoin', 'round');
      if (s.tool === 'hl') el.setAttribute('stroke-opacity', '0.45');   // 형광펜은 판서처럼 비쳐 보이게
      if (!el.getAttribute('fill')) el.setAttribute('fill', s.fill ? (s.color || '#1d1d1f') + '33' : 'none');
      svg.append(el);
    }
  }
  return svg;
}
// 획 하나를 SVG 요소들로(화살표는 몸통과 머리 두 개). 순수 계산이라 시험에서 shapes.js 와 맞물리는지 본다
export function strokeEls(NS, s, aspect, pt) {
  const mk = (tag, attrs) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v)); return el; };
  if (Array.isArray(s.pts)) {
    const p = []; for (let i = 0; i + 1 < s.pts.length; i += 3) p.push(pt([s.pts[i], s.pts[i + 1]]));
    return [mk('polyline', { points: p.join(' '), fill: 'none' })];
  }
  if (!s.kind) return [];
  const pts = shapePoints(s, aspect);
  if (s.kind === 'line') return [mk('polyline', { points: pts.map(pt).join(' '), fill: 'none' })];
  if (s.kind === 'arrow') {
    const [[x1, y1], [x2, y2]] = pts;
    const a = Math.atan2((y2 - y1) * aspect, x2 - x1), L = Math.max(0.025, (s.w || 0.004) * 4);
    const head = [-0.5, 0.5].map(d => [x2 - L * Math.cos(a + d), y2 - L * Math.sin(a + d) / aspect]);
    return [mk('polyline', { points: pts.map(pt).join(' '), fill: 'none' }),
            mk('polyline', { points: [head[0], [x2, y2], head[1]].map(pt).join(' '), fill: 'none' })];
  }
  return [mk('polygon', { points: pts.map(pt).join(' ') })];
}

// ================= 교사 =================
export function mountTeacherTasks(el, { rid }) {
  const root = h('section', { class: 'tasks', 'aria-label': '과제' });
  el.replaceChildren(root);
  let tasks = [], openTid = '', subs = [], unsubTasks = null, unsubSubs = null, alive = true;

  const post = (path, body) => api.teacherPost(`/rooms/${enc(rid)}/tasks${path}`, body);
  const patch = (tid, body) => api.teacherPatch
    ? api.teacherPatch(`/rooms/${enc(rid)}/tasks/${enc(tid)}`, body)
    : Promise.reject(new Error('과제 고치기를 아직 붙이지 않았어요(통합 대기).'));

  function watchSubs(tid) {
    unsubSubs?.(); unsubSubs = null; subs = [];
    if (!tid) return;
    api.watchQuery(`class_rooms/${rid}/tasks/${tid}/subs`, { limit: 60 }, docs => { subs = docs.sort((a, b) => (a.no || 0) - (b.no || 0)); render(); },
      () => toast('제출을 불러오지 못했어요.', null, { error: true }))
      .then(u => { if (alive && openTid === tid) unsubSubs = u; else u?.(); });
  }

  function createForm() {
    const title = h('input', { 'data-key': 'new-title', maxlength: '60', placeholder: '과제 제목', 'aria-label': '과제 제목' });
    const body = h('textarea', { 'data-key': 'new-body', maxlength: '1000', rows: '2', placeholder: '설명(쓰지 않아도 돼요)', 'aria-label': '과제 설명' });
    const kind = h('select', { 'data-key': 'new-kind', 'aria-label': '제출 형식' }, h('option', { value: 'text' }, '글로 내기'), h('option', { value: 'drawing' }, '그림으로 내기'));
    const due = h('input', { 'data-key': 'new-due', type: 'datetime-local', 'aria-label': '마감(쓰지 않아도 돼요)' });
    const redo = h('input', { 'data-key': 'new-redo', type: 'checkbox', id: 'task-new-redo' });
    const btn = h('button', { class: 'btn primary', type: 'submit' }, '과제 내기');
    return h('form', { class: 'task-new', onsubmit: async e => {
      e.preventDefault();
      if (!title.value.trim()) { title.focus(); toast('과제 제목을 적어 주세요.'); return; }
      btn.disabled = true;
      try {
        await post('', { title: title.value, body: body.value, kind: kind.value, dueAt: due.value ? new Date(due.value).getTime() : 0, allowResubmit: redo.checked });
        title.value = ''; body.value = ''; due.value = ''; redo.checked = false;
        toast('과제를 냈어요.');
      } catch (er) { toast(errText(er), null, { error: true }); }
      btn.disabled = false;
    } }, h('h3', {}, '새 과제'), title, body, h('div', { class: 'row' }, kind, due),
      h('label', { for: 'task-new-redo', class: 'check' }, redo, ' 다시 내기 허용'), btn);
  }

  function subRow(tid, s) {
    const comment = h('input', { 'data-key': `c-${s.id}`, maxlength: '300', placeholder: '댓글', 'aria-label': `${s.no}번 댓글` });
    const send = async stamp => {
      try { await post(`/${enc(tid)}/subs/${enc(s.id)}/feedback`, { comment: comment.value, stamp }); comment.value = ''; toast('피드백을 보냈어요.'); }
      catch (er) { toast(errText(er), null, { error: true }); }
    };
    const work = s.kind === 'drawing' ? drawingSvg(s.drawing) : h('p', { class: 'task-text' }, s.text || '');
    const fb = s.feedback ? h('p', { class: 'task-feedback' }, s.feedback.stamp ? `[${stampLabel(s.feedback.stamp)}] ` : '', s.feedback.comment || '') : null;
    return h('li', { class: 'task-sub' },
      h('div', { class: 'task-sub-head' }, h('strong', {}, `${s.no}번`), ` ${fmt(s.submittedAt)}`, s.count > 1 ? ` (${s.count}번째)` : ''),
      work, fb,
      h('div', { class: 'row' }, comment,
        ...STAMPS.map(st => h('button', { class: 'btn', type: 'button', onclick: () => send(st.id) }, st.label)),
        h('button', { class: 'btn', type: 'button', onclick: () => send('') }, '댓글만'),
        h('button', { class: 'btn', type: 'button', 'aria-pressed': s.redo ? 'true' : 'false', onclick: async () => {
          try { await post(`/${enc(tid)}/subs/${enc(s.id)}/redo`, { allow: !s.redo }); } catch (er) { toast(errText(er), null, { error: true }); }
        } }, s.redo ? '다시 내기 허용됨' : '다시 내기 허용')));
  }

  function taskItem(t) {
    const open = t.id === openTid;
    const head = h('button', { class: 'task-head', type: 'button', 'aria-expanded': open ? 'true' : 'false', onclick: () => {
      openTid = open ? '' : t.id; watchSubs(openTid); render();
    } }, h('strong', {}, t.title), ` ${t.kind === 'drawing' ? '그림' : '글'}`, t.dueAt ? ` 마감 ${fmt(t.dueAt)}` : '', t.status === 'closed' ? ' (닫힘)' : '');
    if (!open) return h('li', { class: 'task' }, head);
    return h('li', { class: 'task open' }, head,
      t.body ? h('p', { class: 'task-body' }, t.body) : null,
      h('div', { class: 'row' },
        h('button', { class: 'btn', type: 'button', onclick: () => patch(t.id, { status: t.status === 'closed' ? 'open' : 'closed' }).catch(er => toast(errText(er), null, { error: true })) }, t.status === 'closed' ? '다시 열기' : '과제 닫기'),
        h('button', { class: 'btn', type: 'button', onclick: () => patch(t.id, { allowResubmit: !t.allowResubmit }).catch(er => toast(errText(er), null, { error: true })) }, t.allowResubmit ? '모두 다시 내기 막기' : '모두 다시 내기 허용')),
      h('p', { class: 'muted' }, `낸 학생 ${subs.length}명`),
      h('ul', { class: 'task-subs' }, subs.map(s => subRow(t.id, s))));
  }

  function render() {
    keepInputs(root, () => root.replaceChildren(
      h('h2', {}, '과제'), createForm(),
      tasks.length ? h('ul', { class: 'task-list' }, tasks.map(taskItem)) : h('p', { class: 'muted' }, '아직 낸 과제가 없어요.')));
  }
  render();
  api.watchQuery(`class_rooms/${rid}/tasks`, { orderBy: ['createdAt', 'desc'], limit: 200 }, docs => { tasks = docs; render(); },
    () => toast('과제를 불러오지 못했어요.', null, { error: true }))
    .then(u => { if (alive) unsubTasks = u; else u?.(); });
  return () => { alive = false; unsubTasks?.(); unsubSubs?.(); };
}

// ================= 학생 =================
const STUDENT_TASKS = 30;   // 학생 화면에 보이는 과제 수(최근 것부터)
const LIVE_SUBS = 10;       // 내 제출을 실시간으로 듣는 과제 수 상한
const ONCE = Symbol('once');
// 아직 낼 수 있는 과제(열림, 마감 전) 가운데 최근 것부터 LIVE_SUBS 개. 순수 함수라 시험한다
export function liveTaskIds(tasks, nowMs) {
  return tasks.filter(t => t.status !== 'closed' && t.status !== 'deleted' && !(t.dueAt && nowMs > t.dueAt))
    .slice(0, LIVE_SUBS).map(t => t.id);
}
export function mountStudentTasks(el, { rid, sid, drawing = () => null }) {
  const root = h('section', { class: 'tasks kid', 'aria-label': '내 과제' });
  el.replaceChildren(root);
  let tasks = [], mine = {}, alive = true;
  const unsubs = new Map();
  let unsubTasks = null;

  async function submit(t, ta, btn) {
    btn.disabled = true;
    try {
      let body;
      if (t.kind === 'drawing') {
        const d = drawing();
        if (!d) { toast('그림을 그린 수업 화면에서 낼 수 있어요.'); btn.disabled = false; return; }
        body = { drawing: d };
      } else {
        if (!ta.value.trim()) { ta.focus(); toast('낼 글을 적어 주세요.'); btn.disabled = false; return; }
        body = { text: ta.value };
      }
      await api.studentCall('POST', `/rooms/${enc(rid)}/tasks/${enc(t.id)}/submit`, body);
      toast('냈어요!');
    } catch (er) {
      if (api.isKicked(er)) toast('다시 들어와야 해요. 코드를 넣어 주세요.', null, { error: true });
      else toast(errText(er), null, { error: true });
    }
    btn.disabled = false;
  }

  function item(t) {
    const s = mine[t.id];
    const done = !!(s && s.submittedAt);
    const canRedo = done && (t.allowResubmit || s.redo);
    const closed = t.status === 'closed' || (t.dueAt && Date.now() > t.dueAt);
    const ta = t.kind === 'text' ? h('textarea', { 'data-key': `t-${t.id}`, maxlength: '2000', rows: '3', 'aria-label': `${t.title} 답` }) : null;
    const btn = h('button', { class: 'btn primary big', type: 'button' }, done ? '다시 내기' : (t.kind === 'drawing' ? '지금 그림 내기' : '내기'));
    btn.addEventListener('click', () => submit(t, ta, btn));
    return h('li', { class: 'task' + (done ? ' done' : '') },
      h('h3', {}, t.title),
      t.body ? h('p', {}, t.body) : null,
      t.dueAt ? h('p', { class: 'muted' }, `마감 ${fmt(t.dueAt)}`) : null,
      done ? h('p', { class: 'task-state' }, `냈어요 (${fmt(s.submittedAt)})`) : h('p', { class: 'task-state' }, '아직 안 냈어요'),
      s?.feedback ? h('p', { class: 'task-feedback' }, s.feedback.stamp ? `${stampLabel(s.feedback.stamp)}! ` : '', s.feedback.comment || '') : null,
      closed ? h('p', { class: 'muted' }, '마감됐어요') : (!done || canRedo) ? [ta, btn] : null);
  }

  function render() {
    keepInputs(root, () => root.replaceChildren(h('h2', {}, '내 과제'),
      tasks.length ? h('ul', { class: 'task-list' }, tasks.map(item)) : h('p', {}, '아직 과제가 없어요.')));
  }

  // 내 제출 문서(subs/{sid})는 **아직 낼 수 있는 과제만** 실시간으로 듣는다(최대 LIVE_SUBS 개). 닫히거나 마감된 과제는
  // 한 번만 읽고 바로 구독을 끊는다. 예전에는 과제 50개를 모두 들어 30명이면 1,500개 구독이었다(T02 D-T02-6).
  function syncSubs() {
    const live = new Set(liveTaskIds(tasks, Date.now()));
    const want = new Set(tasks.map(t => t.id));
    for (const [tid, u] of unsubs) {
      const drop = !want.has(tid) || (live.has(tid) ? u === ONCE : u !== ONCE);   // 열린 과제가 다시 열리면 실시간으로, 닫히면 끊는다
      if (!drop) continue;
      if (u !== ONCE) u?.();
      unsubs.delete(tid);
      if (!want.has(tid)) delete mine[tid];
    }
    for (const tid of want) {
      if (unsubs.has(tid)) continue;
      if (live.has(tid)) {
        unsubs.set(tid, null);
        api.watchDoc(`class_rooms/${rid}/tasks/${tid}/subs/${sid}`, d => { mine[tid] = d; render(); }, () => {})
          .then(u => { if (alive && unsubs.has(tid) && unsubs.get(tid) === null) unsubs.set(tid, u); else u?.(); });
      } else if (!(tid in mine)) {
        unsubs.set(tid, ONCE);   // 한 번 읽기: 첫 값을 받으면 끊는다
        let stop = null, got = false;
        api.watchDoc(`class_rooms/${rid}/tasks/${tid}/subs/${sid}`, d => { mine[tid] = d; got = true; stop?.(); render(); }, () => {})
          .then(u => { stop = u; if (got || !alive) u?.(); });
      }
    }
  }

  render();
  api.watchQuery(`class_rooms/${rid}/tasks`, { orderBy: ['createdAt', 'desc'], limit: STUDENT_TASKS }, docs => { tasks = docs.filter(t => t.status !== 'deleted'); syncSubs(); render(); },
    () => toast('과제를 불러오지 못했어요.', null, { error: true }))
    .then(u => { if (alive) unsubTasks = u; else u?.(); });
  return () => { alive = false; unsubTasks?.(); for (const u of unsubs.values()) if (u !== ONCE) u?.(); unsubs.clear(); };
}
