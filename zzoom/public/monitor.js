// 학생 풀이 보기(선생님만): 각자 그리기 때 학생 판서를 12칸씩 한꺼번에 본다(docs/advisor/rounds/D2-advisor.md Q2).
// 읽기만 한다. 학생 판서를 저장하거나 내려받게 하지 않는다. 기기 화면을 찍지 않고 이 앱의 판서만 보인다.
//   const m = openMonitor({ lid, rid, seats, api, getLesson, onLesson, onShow, onHide? });  m.close();
//   onShow(no, sid): '모두에게 띄우기'를 눌렀을 때. Promise 를 돌려주면 끝날 때까지 기다리고, 실패하면 그 까닭을 창 안에 보인다.
//   onHide(no, sid): 있으면 띄운 학생을 크게 볼 때 단추가 '띄우기 내리기'로 바뀐다.
// 읽기 비용: 보이는 칸의 학생만 구독하고, 묶음 넘김과 쪽 바뀜과 닫기 때 모두 해제한다.
import { getStroke } from './vendor/perfect-freehand-1.2.3.mjs';
import { shapePoints } from './shapes.js';
import { seatStates } from './seats.js';
import { drawPage } from './lesson.js';
import { h, errText } from './ui.js';

export const GROUP = 12;
const RETRY_BASE_MS = 5000, RETRY_MAX_MS = 30000, RETRY_MAX_STEP = 3;

// ---- 구독 관리(DOM 없음, 시험 가능) ----
// want(page, sids): 보일 학생만 남기고 나머지는 해제한다. 쪽이 바뀌면 모두 새로 연다.
// 늦게 열린 구독은 바로 닫고, 해제한 구독에서 늦게 온 결과는 버린다(lesson.js 의 keep 과 같은 까닭).
export function createWatcher({ api, lid, onChange = () => {}, setT = setTimeout, clearT = clearTimeout, isVisible = () => typeof document === 'undefined' || !document.hidden }) {
  const live = new Map();   // sid → { offs, list, epoch, dead, failed, timer }
  let page = 0, closed = false;
  const stop = off => { try { off?.(); } catch { /* 무시 */ } };
  function drop(sid) {
    const e = live.get(sid);
    if (!e) return;
    live.delete(sid); e.dead = true; clearT(e.timer);
    for (const off of e.offs.splice(0)) stop(off);
  }
  function open(sid, retries = 0) {
    const e = { offs: [], list: null, epoch: null, dead: false, failed: false, timer: 0, retries, ready: new Set() };
    live.set(sid, e);
    const base = `class_lessons/${lid}/mine/${sid}`;
    // 실시간 구독은 오류가 나면 끝난다. 아직 보고 있는 칸이면 잠시 뒤 다시 연다
    const fail = () => {
      if (e.dead || e.failed) return;
      e.failed = true;
      for (const off of e.offs.splice(0)) stop(off);
      const nextRetries = Math.min(RETRY_MAX_STEP, e.retries + 1);
      const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** e.retries);
      e.timer = setT(() => {
        e.timer = 0;
        if (e.dead) return;
        if (!isVisible()) { e.pendingRetry = true; e.nextRetries = nextRetries; return; }
        drop(sid); open(sid, nextRetries);
      }, delay);
      onChange(sid);
    };
    const keep = off => { if (e.dead || e.failed) stop(off); else e.offs.push(off); };
    const put = (source, patch) => {
      if (e.dead || e.failed) return;
      Object.assign(e, patch); e.ready.add(source);
      if (e.ready.size === 2) e.retries = 0;
      onChange(sid);
    };
    api.watchQuery(`${base}/strokes`, { where: [['page', '==', page]] }, docs => put('strokes', { list: docs }), fail).then(keep, fail);
    api.watchDoc(`${base}/pages/p${page}`, d => put('page', { epoch: Number(d?.epoch) || 0 }), fail).then(keep, fail);
  }
  return {
    want(p, sids) {
      if (closed) return;
      const next = new Set(sids.filter(Boolean));
      for (const sid of [...live.keys()]) if (p !== page || !next.has(sid)) drop(sid);
      page = p;
      for (const sid of next) if (!live.has(sid)) open(sid);
    },
    // 지금 세대의 선만. 선과 세대가 둘 다 오기 전에는 null(지운 선이 잠깐 보이지 않게)
    strokes(sid) {
      const e = live.get(sid);
      if (!e || e.list === null || e.epoch === null) return null;
      return e.list.filter(s => (Number(s.epoch) || 0) === e.epoch);
    },
    failed: sid => !!live.get(sid)?.failed,
    size: () => live.size,
    resume() {
      if (closed || !isVisible()) return;
      for (const [sid, e] of [...live]) {
        if (e.pendingRetry && !e.dead) { const retries = e.nextRetries; drop(sid); open(sid, retries); }
      }
    },
    close() { closed = true; for (const sid of [...live.keys()]) drop(sid); }
  };
}

// 차례: 번호 차례. 손든 학생 먼저 보기면 손든 차례로 앞에 둔다
export function orderSeats(states, handsFirst) {
  if (!handsFirst) return states;
  return [...states].sort((a, b) => (a.hand || 1e9) - (b.hand || 1e9) || a.no - b.no);
}

// ---- 그리기(draw.js 의 paint 와 같은 모양) ----
function paint(ctx, s, w, ht, aspect) {
  ctx.save();
  if (s.tool === 'shape') {
    ctx.strokeStyle = s.color; ctx.lineWidth = Math.max(1, s.w * w); ctx.lineJoin = ctx.lineCap = 'round';
    const p = shapePoints(s, aspect).map(([x, y]) => [x * w, y * ht]);
    ctx.beginPath(); p.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    if (!['line', 'arrow'].includes(s.kind)) ctx.closePath();
    if (s.fill) { ctx.globalAlpha = 0.2; ctx.fillStyle = s.color; ctx.fill(); ctx.globalAlpha = 1; }
    ctx.stroke();
    if (s.kind === 'arrow') {
      const [[x1, y1], [x2, y2]] = p, a = Math.atan2(y2 - y1, x2 - x1), L = Math.max(w < 400 ? 5 : 10, s.w * w * 4);
      ctx.beginPath();
      for (const d of [-0.45, 0.45]) { ctx.moveTo(x2, y2); ctx.lineTo(x2 - L * Math.cos(a + d), y2 - L * Math.sin(a + d)); }
      ctx.stroke();
    }
  } else {
    const pts = [];
    for (let i = 0; i + 2 < (s.pts || []).length; i += 3) pts.push([s.pts[i] * w, s.pts[i + 1] * ht, s.pts[i + 2]]);
    const hl = s.tool === 'hl';
    const out = getStroke(pts, { size: Math.max(1.5, s.w * w * (hl ? 3 : 1)), thinning: hl ? 0 : 0.5, smoothing: 0.5, streamline: 0.4 });
    if (out.length) {
      ctx.globalAlpha = hl ? 0.4 : 1; ctx.fillStyle = s.color;
      ctx.beginPath(); out.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.fill();
    }
  }
  ctx.restore();
}
function drawCanvas(canvas, strokes, bg, aspect) {
  const w = canvas.clientWidth, ht = w * aspect;
  if (!w) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(ht * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (bg) ctx.drawImage(bg, 0, 0, w, ht);
  const z = s => (s.tool === 'hl' ? 0 : 1);   // 형광펜이 아래
  for (const s of [...(strokes || [])].sort((a, b) => z(a) - z(b))) paint(ctx, s, w, ht, aspect);
}

const CONN = { online: '', stale: '끊김', left: '나감', never: '안 들어옴' };

export function openMonitor({ lid, rid, seats = 0, api, getLesson, onLesson, onShow, onHide }) {
  let lesson = getLesson?.() || null, closed = false;
  let people = {}, hands = [], nicks = {};
  let group = 0, handsFirst = false, bigNo = 0, busy = false;
  let bg = null, bgKey = '', bgGen = 0, bgFails = 0, bgTimer = 0, aspect = 0.75;
  const offs = [], dirty = new Set();
  const btn = (label, cls, onclick) => h('button', { class: cls, type: 'button', onclick }, label);

  // ---- 틀 ----
  const title = h('h2', { tabindex: '-1' }, '학생 풀이 보기');
  const where = h('span', { class: 'mon-where' });
  const first = btn('손든 학생 먼저', 'btn-plain toggle', () => { handsFirst = !handsFirst; group = 0; update(); });
  const prev = btn('이전 묶음', 'btn-plain', () => { group--; update(); });
  const next = btn('다음 묶음', 'btn-plain', () => { group++; update(); });
  const range = h('span', { class: 'mon-range', 'aria-live': 'polite' });
  const pager = h('div', { class: 'mon-pager', role: 'group', 'aria-label': '학생 묶음' }, prev, range, next);
  const note = h('p', { class: 'mon-note', role: 'status', hidden: true });
  let noteTimer = 0;
  const say = text => { note.textContent = text; note.hidden = !text; clearTimeout(noteTimer); if (text) noteTimer = setTimeout(() => say(''), 5000); };

  // 칸은 한 번만 만들고 내용만 바꾼다(소식이 올 때마다 초점이 날아가지 않게)
  const grid = h('div', { class: 'mon-grid' });
  const makeFrame = () => {
    const canvas = h('canvas', { class: 'mon-canvas', 'aria-hidden': 'true' }), empty = h('span', { class: 'mon-empty' });
    return { canvas, empty, el: h('span', { class: 'mon-paper' }, canvas, empty) };
  };
  const tiles = Array.from({ length: GROUP }, () => {
    const name = h('span', { class: 'mon-name' }), tag = h('span', { class: 'mon-tag' }), f = makeFrame();
    const t = { ...f, name, tag, no: 0, sid: '' };
    t.btn = h('button', { class: 'mon-tile', type: 'button', onclick: () => { bigNo = t.no; say(''); update(); back.focus(); } }, h('span', { class: 'mon-head' }, name, tag), f.el);
    grid.append(t.btn);
    return t;
  });

  // 크게 보기: 선생님만 본다. 모두에게 띄우는 단추는 여기에만 있다
  const bigF = makeFrame(), bigTag = h('span', { class: 'mon-tag' });
  const back = btn('모두 보기', 'btn-plain', () => leaveBig());
  const showBtn = btn('모두에게 띄우기', 'btn-primary', async () => {
    const s = find(bigNo), sid = sidOf(bigNo);
    if (!sid || busy) return;
    const down = showBtn.dataset.down === '1';
    busy = true; update();
    try { await (down ? onHide : onShow)?.(s.no, sid); if (!closed) say(down ? '띄운 풀이를 내렸어요.' : `${s.no}번 풀이를 모두에게 띄웠어요.`); }
    catch (e) { if (!closed) say(errText(e)); }
    finally { busy = false; update(); }
  });
  const big = { ...bigF, no: 0, sid: '' };
  const bigBox = h('div', { class: 'mon-big' }, bigF.el);

  // 각자 그리기가 아닐 때
  const start = btn('각자 그리기 시작', 'btn-primary', async () => {
    start.disabled = true;
    try { await api.lessonState(lid, { mode: 'mine' }); } catch (e) { if (!closed) say(errText(e)); } finally { start.disabled = false; }
  });
  const guide = h('div', { class: 'mon-guide' }, h('p', { class: 'big-note' }, '각자 그리기를 시작하면 볼 수 있어요'), start);

  const close = btn('닫기', 'btn-plain', () => shut());
  const dlg = h('dialog', { class: 'mon', 'aria-label': '학생 풀이 보기' },
    h('div', { class: 'mon-bar' }, back, title, where, bigTag, h('span', { class: 'spacer' }), first, pager, showBtn, close),
    note, guide, grid, bigBox);
  dlg.addEventListener('contextmenu', e => { if (e.target.closest?.('.mon-paper')) e.preventDefault(); });   // 그림으로 저장하는 메뉴를 열지 않는다
  dlg.addEventListener('cancel', e => { if (bigNo) { e.preventDefault(); leaveBig(); } });   // Esc: 크게 보던 중이면 모두 보기로
  dlg.addEventListener('close', () => shut());

  // ---- 상태 ----
  let states = [];
  const find = no => states.find(s => s.no === no);
  const sidOf = no => people[no]?.sid || '';
  const watcher = createWatcher({ api, lid, onChange: sid => { dirty.add(sid); later(); } });
  const visibilityChanged = () => { if (!document.hidden) watcher.resume(); };
  document.addEventListener('visibilitychange', visibilityChanged);
  let raf = 0;
  const later = () => { if (!raf && !closed) raf = requestAnimationFrame(() => { raf = 0; paintDirty(); }); };

  function leaveBig() {
    const no = bigNo;
    bigNo = 0; update();
    (tiles.find(t => t.no === no && !t.btn.hidden)?.btn || title).focus();
  }
  function update() {
    if (closed) return;
    states = seatStates({ seats, people, hands, nicks });
    const on = lesson?.mode === 'mine', page = drawPage(lesson);
    if (!on || !find(bigNo)) bigNo = 0;
    const list = orderSeats(states, handsFirst), groups = Math.max(1, Math.ceil(list.length / GROUP));
    group = Math.min(groups - 1, Math.max(0, group));
    const cells = list.slice(group * GROUP, (group + 1) * GROUP);

    guide.hidden = on; grid.hidden = !on || !!bigNo; bigBox.hidden = !bigNo;
    back.hidden = showBtn.hidden = bigTag.hidden = !bigNo;
    first.hidden = !on || !!bigNo; pager.hidden = !on || !!bigNo || groups < 2; where.hidden = !on;
    where.textContent = `${page}쪽`;
    first.setAttribute('aria-pressed', String(handsFirst));
    range.textContent = `${group * GROUP + 1}~${group * GROUP + cells.length} / ${list.length}명`;
    prev.disabled = group === 0; next.disabled = group >= groups - 1;
    const size = cells.length <= 2 ? 's' : cells.length <= 4 ? 'm' : cells.length <= 6 ? 'l' : cells.length <= 9 ? 'xl' : 'full';
    if (size !== grid.dataset.size) { grid.dataset.size = size; dirty.add('*'); }   // 칸 크기가 바뀌면 모두 다시 그린다

    tiles.forEach((t, i) => {
      const s = cells[i];
      t.btn.hidden = !s;
      const sid = s ? sidOf(s.no) : '';
      if (t.sid !== sid || t.no !== (s?.no || 0)) dirty.add(sid);
      t.no = s?.no || 0; t.sid = sid;
      if (!s) return;
      t.name.textContent = `${s.no}번 ${s.nick}`;
      t.tag.textContent = tagText(s);
      t.btn.classList.toggle('mon-tile--hand', !!s.hand);
      t.btn.disabled = !sid;   // 아직 안 들어온 자리는 종이 없이 번호만
    });
    const b = find(bigNo);
    title.textContent = b ? `${b.no}번 ${b.nick}` : '학생 풀이 보기';
    big.no = bigNo;
    const bs = bigNo ? sidOf(bigNo) : '';
    if (big.sid !== bs) dirty.add(bs);
    big.sid = bs;
    bigTag.textContent = b ? tagText(b) : '';
    const down = !!onHide && !!bs && lesson?.shownSid === bs;
    showBtn.dataset.down = down ? '1' : '';
    showBtn.textContent = down ? '띄우기 내리기' : '모두에게 띄우기';

    // 보이는 칸과 크게 보는 학생만 읽는다
    watcher.want(page, on ? [...cells.map(s => sidOf(s.no)), bs] : []);
    if (on) loadBackground(page);
    for (const t of [...tiles, big]) label(t);
    later();
  }
  const tagText = s => [s.hand ? `✋ 손 ${s.hand}` : '', CONN[s.conn], sidOf(s.no) && lesson?.shownSid === sidOf(s.no) ? '띄우는 중' : ''].filter(Boolean).join(', ');
  // 칸 가운데 글과 읽어 주는 이름
  function label(t) {
    if (!t.no) return;
    const list = t.sid ? watcher.strokes(t.sid) : [];
    t.empty.textContent = t.sid && watcher.failed(t.sid) ? '다시 불러오는 중' : list === null ? '불러오는 중' : list.length ? '' : '아직 없음';
    if (t === big) { showBtn.disabled = busy || (showBtn.dataset.down !== '1' && !list?.length); return; }
    t.btn.setAttribute('aria-label', [t.name.textContent.trim(), t.tag.textContent, ...(t.sid ? [t.empty.textContent || '풀이 있음', '크게 보기'] : [])].filter(Boolean).join(', '));
  }
  function paintDirty() {
    if (closed) return;
    const all = dirty.has('*');
    for (const t of [...tiles, big]) {
      if (!t.no || !(all || dirty.has(t.sid))) continue;
      label(t);
      t.canvas.style.setProperty('--ar', String(aspect));
      drawCanvas(t.canvas, t.sid ? watcher.strokes(t.sid) : [], bg, aspect);
    }
    dirty.clear();
  }
  const repaintAll = () => { dirty.add('*'); later(); };
  const ro = new ResizeObserver(repaintAll);
  for (const el of [grid, bigBox]) ro.observe(el);

  // ---- 자료 그림: 쪽마다 한 번만 받아 모든 칸이 나눠 쓴다(공개한 쪽만) ----
  async function loadBackground(page) {
    const open = Array.isArray(lesson?.revealed) && lesson.revealed.includes(page), key = `${page}:${open}`;
    if (key === bgKey) return;
    if (bgKey) bgFails = 0;
    bgKey = key; clearTimeout(bgTimer);
    const gen = ++bgGen, stale = () => closed || gen !== bgGen;
    bg = null; repaintAll();
    let img = null;
    if (open) {
      let url = '';
      try {
        const blob = await api.pageBlob(lid, page);
        if (stale()) return;
        if (blob) { url = URL.createObjectURL(blob); img = new Image(); img.src = url; await img.decode(); }
      } catch (e) {
        img = null;
        if (stale()) return;
        // 404 는 빈 쪽이라 흰 바탕 그대로. 끊김이면 잠시 뒤 다시(3초에서 두 배씩 최대 30초)
        if (!e?.status || e.status >= 500 || e.status === 429) bgTimer = setTimeout(() => { if (!stale()) { bgKey = ''; loadBackground(page); } }, Math.min(30000, 3000 * 2 ** bgFails++));
      } finally { if (url) URL.revokeObjectURL(url); }
    }
    if (stale()) return;
    bg = img; aspect = img?.naturalWidth ? img.naturalHeight / img.naturalWidth : 0.75;
    repaintAll();
  }

  // ---- 열고 닫기 ----
  const keep = p => p.then(off => { if (closed) { try { off?.(); } catch { /* 무시 */ } } else offs.push(off); }, () => lost());
  const lost = () => { if (!closed) say('실시간 연결이 끊겼어요. 닫았다가 다시 열어 주세요.'); };
  const sub = (path, set) => keep(api.watchQuery(path, {}, docs => { if (!closed) { set(docs); update(); } }, lost));
  function shut() {
    if (closed) return;
    closed = true;
    watcher.close();
    document.removeEventListener('visibilitychange', visibilityChanged);
    for (const off of offs.splice(0)) try { off?.(); } catch { /* 무시 */ }
    clearInterval(tick); clearTimeout(noteTimer); clearTimeout(bgTimer); cancelAnimationFrame(raf); ro.disconnect();
    bg = null;
    if (dlg.open) dlg.close();   // 초점은 연 단추로 돌아간다
    dlg.remove();
  }
  const tick = setInterval(update, 15000);   // 끊김 판정은 시간이 흐르며 바뀐다
  document.body.append(dlg);
  dlg.showModal();
  title.focus();
  update();
  sub(`class_lessons/${lid}/people`, docs => { people = Object.fromEntries(docs.map(d => [d.no || d.id, d])); });
  sub(`class_lessons/${lid}/hands`, docs => { hands = docs.map(d => ({ no: d.no, at: d.at })); });
  sub(`class_rooms/${rid}/seats`, docs => { nicks = Object.fromEntries(docs.map(d => [d.id, d.nick || ''])); });
  offs.push(onLesson?.(l => {
    if (closed) return;
    if (l?.status === 'ended') { queueMicrotask(shut); return; }
    lesson = l; update();
  }));
  return { close: shut };
}
