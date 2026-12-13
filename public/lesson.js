// 수업 화면 틀(교사와 학생 같이 씀). 판서(줄 D, draw.js 의 createBoard)와 좌석표(줄 E, seats.js 의 renderSeats,
// startHeartbeat)를 이 파일의 접착 코드(mountBoard, mountSeats, mountStudentBar)로 붙인다.
// 두 모듈을 불러오지 못해도 틀은 뜨고 그 자리에 안내만 보인다.
//   ctx = { role:'teacher'|'student', rid, lid, no?, sid?, room, lesson(지금 수업 문서), api(이 앱의 api.js), onLesson(fn) }
import { h, icon, show, toast, topRight, kstText, errText } from './ui.js';

const listeners = new Set();
let current = null;   // 지금 수업 문서

async function plug(el, mount, ctx, label) {
  el.replaceChildren(h('div', { class: 'placeholder' }, `${label}을 불러오는 중…`));
  try {
    const r = await mount(el, ctx);
    return r || null;
  } catch (e) {
    console.warn('[lesson]', label, e);
    el.replaceChildren(h('div', { class: 'placeholder' }, `${label}을 불러오지 못했어요. 화면을 새로 고쳐 주세요.`));
    return null;
  }
}

// 판서 쪽 번호: 수업 진행의 현재 단계 step.pageNo(쪽 항목에 처음 넣을 때 고정, MVP-CONTRACT). 옛 수업 문서는 page.
// 둘 다 1부터 센다(lib/lessons.js, lib/shapes.js, 감사 2차 N2). 질문 단계(step.kind 'question')는 앞 쪽을 그대로 둔다.
export const drawPage = l => Number(l?.step?.pageNo) || Number(l?.page) || 1;
const isRetry = e => !e || e.status === 0 || e.status >= 500 || e.code === 'network';

// ---- 판서 ----
async function mountBoard(el, ctx) {
  const D = await import('./draw.js');
  const { PALETTE, shapePoints } = await import('./shapes.js');
  const { api, lid, role } = ctx;
  const isT = role === 'teacher';
  const canvas = h('canvas', { class: 'board-canvas' });
  const wrap = h('div', { class: 'board-wrap' }, canvas);
  const tools = h('div', { class: 'board-tools', role: 'toolbar', 'aria-label': '판서 도구' });
  const lockNote = h('span', { class: 'muted small', hidden: true }, '선생님이 판서를 잠갔어요');
  el.replaceChildren(h('div', { class: 'board-col' }, tools, wrap));

  let lesson = ctx.lesson, page = drawPage(lesson), epoch = 0;
  let mine = false;           // 학생이 각자 그리기 중인가
  let mainList = [], shownList = [];
  let offMain = null, offPage = null, offShown = null;
  let sub = '';               // 지금 구독 열쇠(바뀔 때만 다시 구독)
  let subGen = 0;             // 구독을 새로 열 때마다 오르는 번호. 열쇠 글자만 비교하면 1쪽, 2쪽, 1쪽으로 돌아왔을 때 앞 구독이 남는다(F-8)
  let bgKey = '', bgUrl = '', bgGen = 0, bgFails = 0;  // 바탕 쪽 그림(자료). 불러오는 중에 쪽이 바뀌면 늦게 온 그림은 버린다

  // 묶음의 범위는 그린 순간 값(meta.scope)으로 보낸다. 지금 mine 값을 쓰면 모드가 바뀌는 사이 각자 획이 함께로 갈 수 있다(D-T01-3).
  // 늦게 도착해 서버가 받지 않은 획(409)의 안내. 묶음마다 뜨지 않게 짧은 시간에는 한 번만
  const LATE_NOTE = { wrong_mode: '선생님이 그리기 방식을 바꿨어요. 다시 그려 주세요.', wrong_page: '선생님이 다른 쪽으로 넘겼어요.' };
  let lastLateNote = 0;
  const sent = [];            // 내가 이 화면에서 그린 선(되돌리기 차례)
  const gone = new Set();     // 지우는 중이거나 지운 선: 구독이 알려 주기 전에 먼저 화면에서 뺀다
  const send = async (list, meta = {}) => {
    const body = { strokes: list, mine: meta.scope === 'mine' };
    try {
      const r = isT ? await api.teacherPost(`/lessons/${encodeURIComponent(lid)}/strokes`, body)
        : await api.studentCall('POST', `/lessons/${encodeURIComponent(lid)}/strokes`, body);
      for (const [i, s] of (r.strokes || []).entries()) sent.push({ id: s.id, page: s.page, epoch: list[i]?.epoch || 0, mine: body.mine });
      if (sent.length > 200) sent.splice(0, sent.length - 200);
      return r;
    } catch (e) {
      // 지금 보는 쪽과 범위의 세대일 때만 맞춘다. 앞 쪽의 늦은 획이 거절된 값을 쓰면 지금 쪽 판서가 사라져 보인다
      const here = e.extra?.page === page && meta.scope === (mine ? 'mine' : 'shared');
      if (e.code === 'stale_epoch' && here && Number.isInteger(e.extra.epoch)) { epoch = e.extra.epoch; board.setPage(page, epoch); render(); }
      throw isRetry(e) ? Object.assign(e, { retry: true }) : e;
    }
  };
  const board = D.createBoard({ canvas, send, page, epoch, aspect: 0.75, getScope: () => (mine ? 'mine' : 'shared'),
    onError: e => {
      if (e?.code === 'stale_epoch') return;
      // 모드나 쪽이 바뀐 뒤 늦게 도착한 획은 서버가 받지 않는다(409 wrong_mode, wrong_page). 다시 보내지 않고 부드럽게 한 번만 알린다(T1-F)
      const note = LATE_NOTE[e?.code];
      if (note) { const t = Date.now(); if (t - lastLateNote > 5000) { lastLateNote = t; toast(note); } return; }
      toast(errText(e));
    } });

  // 도구 막대: 펜 3색, 형광펜 3색, 도형 6종, 모눈, 채우기, 쪽 지우기
  let cur = null, erasing = false;
  const pick = (btn, t) => { erasing = false; canvas.classList.remove('erasing'); cur?.setAttribute('aria-pressed', 'false'); btn.setAttribute('aria-pressed', 'true'); cur = btn; board.setTool(t); };
  const COLOR_NAME = { '#e5484d': '빨강', '#2f6feb': '파랑', '#1d1d1f': '검정', '#ffe14d': '노랑', '#9be15d': '연두', '#ff8ad8': '분홍' };
  const tbtn = (label, t, swatch = '', accessibleName = label) => {   // swatch: 판서 팔레트 색(데이터라 색만 style 로)
    const name = swatch ? accessibleName : label;
    const b = h('button', { class: 'btn-plain tool' + (swatch ? ' tool-swatch' : ''), type: 'button', 'aria-pressed': 'false', 'aria-label': name, title: name, ...(swatch ? { style: `color:${swatch}` } : {}) }, label);
    b.addEventListener('click', () => pick(b, t));
    return b;
  };
  const colorName = c => COLOR_NAME[String(c).toLowerCase()] || '색';
  const penBtns = PALETTE.pen.map(c => tbtn('●', { tool: 'pen', color: c, w: 0.004 }, c, `${colorName(c)} 펜`));
  const hlBtns = PALETTE.hl.map(c => tbtn('▬', { tool: 'hl', color: c, w: 0.01 }, c, `${colorName(c)} 형광펜`));
  let shapeColor = PALETTE.pen[2], fill = false;
  const SHAPES = [['line', '직선'], ['arrow', '화살표'], ['rect', '사각형'], ['ellipse', '원'], ['tri', '삼각형'], ['poly', '오각형']];
  const shapeBtns = SHAPES.map(([kind, label]) => {
    const b = h('button', { class: 'btn-plain tool', type: 'button', 'aria-pressed': 'false' }, label);
    b.addEventListener('click', () => pick(b, { tool: 'shape', kind, color: shapeColor, w: 0.004, fill, n: 5 }));
    return b;
  });
  const gridBtn = h('button', { class: 'btn-plain tool', type: 'button', 'aria-pressed': 'false' }, '모눈');
  gridBtn.addEventListener('click', () => { const on = gridBtn.getAttribute('aria-pressed') !== 'true'; gridBtn.setAttribute('aria-pressed', String(on)); board.setGrid(on); });
  const fillBtn = h('button', { class: 'btn-plain tool', type: 'button', 'aria-pressed': 'false' }, '채우기');
  fillBtn.addEventListener('click', () => { fill = fillBtn.getAttribute('aria-pressed') !== 'true'; fillBtn.setAttribute('aria-pressed', String(fill)); board.setTool({ fill }); });
  const clearBtn = h('button', { class: 'btn-ghost tool', type: 'button' }, icon('trash'), '쪽 지우기');
  clearBtn.addEventListener('click', async () => {
    if (!window.confirm(mine ? '내 쪽을 모두 지울까요?' : '이 쪽의 판서를 모두 지울까요?')) return;
    try {
      const path = `/lessons/${encodeURIComponent(lid)}/pages/${page}/clear`;
      let r = isT ? await api.teacherPost(path, {}) : await api.studentCall('POST', path, {});
      epoch = r.epoch; board.setPage(page, epoch); render();
      // 서버가 다 못 읽었으면(more) 몇 번 더 불러 남은 옛 선을 지운다. 다시 부르면 세대가 또 오르지만 화면은 그 세대로 맞춘다
      for (let i = 0; r.more && i < 3; i++) {
        r = isT ? await api.teacherPost(path, {}) : await api.studentCall('POST', path, {});
        epoch = r.epoch; board.setPage(page, epoch); render();
      }
    } catch (e) { toast(errText(e)); }
  });
  // ---- 되돌리기와 지우개: 선생님은 아무 선이나, 학생은 자기 선만(서버도 다시 확인한다) ----
  const me = isT ? 'T' : 'n' + ctx.no;
  async function removeStroke(id) {
    if (gone.has(id)) return;
    gone.add(id); render();
    const path = `/lessons/${encodeURIComponent(lid)}/strokes/${encodeURIComponent(id)}`;
    try { if (isT) await api.teacherCall('DELETE', path); else await api.studentCall('DELETE', path + (mine ? '?mine=1' : '')); }
    catch (e) { if (e.status !== 404) { gone.delete(id); render(); throw e; } }
  }
  const undoBtn = h('button', { class: 'btn-plain tool', type: 'button', title: '내가 그린 마지막 선을 지워요' }, icon('undo'), h('span', { class: 'tool-name' }, '되돌리기'));
  let undoing = false;
  undoBtn.addEventListener('click', async () => {
    if (undoing) return;
    undoing = true;
    try {
      if (board.pending()) { await board.flush(); for (let i = 0; i < 20 && board.pending(); i++) await new Promise(r => setTimeout(r, 100)); }   // 방금 그린 선이 저장된 뒤에
      let i = sent.length - 1;
      while (i >= 0 && !(sent[i].page === page && sent[i].epoch === epoch && sent[i].mine === mine && !gone.has(sent[i].id))) i--;
      const id = i >= 0 ? sent.splice(i, 1)[0].id
        : mainList.filter(s => s.by === me && (Number(s.epoch) || 0) === epoch && !gone.has(s.id)).sort((a, b) => (b.at || 0) - (a.at || 0))[0]?.id;   // 새로 고친 뒤
      if (!id) { toast('이 쪽에 되돌릴 내 그림이 없어요.'); return; }
      board.dropSent();
      await removeStroke(id);
    } catch (e) { toast(errText(e)); } finally { undoing = false; }
  });
  const eraseBtn = h('button', { class: 'btn-plain tool', type: 'button', 'aria-pressed': 'false', title: '선을 문지르면 그 선이 지워져요' }, icon('eraser'), h('span', { class: 'tool-name' }, '지우개'));
  eraseBtn.addEventListener('click', () => { pick(eraseBtn, {}); erasing = true; canvas.classList.add('erasing'); });
  const near = (px, py, pts, a, lim) => {   // 점과 꺾은선 사이 거리(폭을 1로 본 길이)
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[i + 1] || pts[i], dx = x2 - x1, dy = (y2 - y1) * a, L = dx * dx + dy * dy;
      const t = L ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * a * dy) / L)) : 0;
      if (Math.hypot(px - x1 - t * dx, (py - y1) * a - t * dy) < lim) return true;
    }
    return false;
  };
  const eraseAt = ev => {
    const r = canvas.getBoundingClientRect(), x = (ev.clientX - r.left) / r.width, y = (ev.clientY - r.top) / r.height, a = board.getAspect(), lim = 12 / r.width;
    for (const s of mainList) {
      if ((Number(s.epoch) || 0) !== epoch || gone.has(s.id) || (!isT && s.by !== me)) continue;
      let pts = [];
      if (s.tool === 'shape') { pts = shapePoints(s, a); if (!['line', 'arrow'].includes(s.kind)) pts = [...pts, pts[0]]; }
      else for (let i = 0; i + 1 < (s.pts || []).length; i += 3) pts.push([s.pts[i], s.pts[i + 1]]);
      if (near(x, y, pts, a, lim + (Number(s.w) || 0) * (s.tool === 'hl' ? 1.5 : 0.5))) removeStroke(s.id).catch(e => toast(errText(e)));
    }
  };
  // 지우개일 때는 판서판이 획을 시작하지 못하게 먼저 가로챈다
  let rubbing = false;
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) wrap.addEventListener(type, ev => {
    if (!erasing) return;
    ev.stopPropagation();
    if (!isT && lesson?.locks?.draw) return;
    if (type === 'pointerdown') { rubbing = true; board.dropSent(); ev.preventDefault(); }
    if (type === 'pointerup' || type === 'pointercancel') { rubbing = false; return; }
    if (rubbing) eraseAt(ev);
  }, true);

  // 도형과 모눈은 접어 둔다: 자료가 크게 보이는 것이 먼저(docs/MVP.md)
  const more = h('div', { class: 'tool-more', hidden: true }, ...shapeBtns, gridBtn, fillBtn);
  const moreBtn = h('button', { class: 'btn-plain tool', type: 'button', 'aria-expanded': 'false' }, icon('shape'), h('span', { class: 'tool-name' }, '도형'));
  moreBtn.addEventListener('click', () => { more.hidden = !more.hidden; moreBtn.setAttribute('aria-expanded', String(!more.hidden)); });
  tools.append(...penBtns, ...hlBtns, eraseBtn, undoBtn, moreBtn, clearBtn, lockNote, more);
  pick(penBtns[2], { tool: 'pen', color: PALETTE.pen[2], w: 0.004 });
  penBtns.forEach((b, i) => b.addEventListener('click', () => { shapeColor = PALETTE.pen[i]; }));   // 도형은 마지막에 고른 펜 색으로

  function render() {
    // 띄운 학생 판서(shown)는 띄운 그 쪽에서만 보인다(다른 쪽 자료 위에 겹치지 않게, C-T03-4). 세대는 지금 화면 세대로 맞춰 보인다
    const extra = shownList.filter(s => (Number(s.page) || 1) === page).map(s => ({ ...s, epoch }));
    // 옛 세대 선(쪽을 지운 뒤 아직 지워지는 중인 선)은 그리지 않는다(감사 4차 M1)
    const cur = mainList.filter(s => (Number(s.epoch) || 0) === epoch && !gone.has(s.id));
    board.setStrokes([...cur, ...extra]);
  }
  // 구독 번호를 비교해 늦게 도착한 해제 함수는 바로 부른다(감사 F-8: SDK 로드 중 쪽이 두 번 바뀌면 옛 구독이 수업 끝까지 남던 것)
  const keep = (gen, off, set) => { if (gen !== subGen || destroyed) { try { off?.(); } catch { /* 무시 */ } return; } set(off); };
  let destroyed = false;
  function resubscribe() {
    const key = `${mine ? 'mine' : 'shared'}:${page}`;
    if (key === sub) return;
    sub = key;
    const gen = ++subGen;
    try { offMain?.(); } catch { /* 무시 */ }
    try { offPage?.(); } catch { /* 무시 */ }
    offMain = offPage = null;
    mainList = []; render();
    const coll = mine ? `class_lessons/${lid}/mine/${ctx.sid}/strokes` : `class_lessons/${lid}/strokes`;
    api.watchQuery(coll, { where: [['page', '==', page]] }, docs => { if (gen === subGen) { mainList = docs; render(); } }, onDenied)
      .then(off => keep(gen, off, f => { offMain = f; })).catch(e => toast(errText(e)));
    // 쪽 지우기 세대: 함께 쪽은 pages, 각자 쪽은 mine/{sid}/pages 를 구독한다(감사 1차 F8 남은 부분 — 각자 쪽을 지운 뒤 새로 고쳐도 지금 세대 선이 보이게)
    const pageDoc = mine ? `class_lessons/${lid}/mine/${ctx.sid}/pages/p${page}` : `class_lessons/${lid}/pages/p${page}`;
    api.watchDoc(pageDoc, d => {
      if (gen !== subGen) return;
      const e = Number(d?.epoch) || 0;
      if (e !== epoch) { epoch = e; board.setPage(page, epoch); render(); }
    }, onDenied).then(off => keep(gen, off, f => { offPage = f; })).catch(() => {});
  }

  // ---- 바탕 쪽 그림(자료) ----
  // 서버 GET /api/lessons/:lid/pages/:pageNo (MVP-CONTRACT, 줄 B). 통합 담당이 api.pageBlob(lid, pageNo) 를 주면 그것을 쓰고,
  // 없으면 api.pageUrl(lid, pageNo) 주소를 출입 머리(교사 Bearer, 학생 X-Class-Pass) 붙여 받는 api.fetchBlob 을 쓴다. 둘 다 없으면 흰 바탕.
  // 404(그 쪽에 자료 없음, 빈 판서 쪽)는 흰 바탕. 그림의 실제 비율로 판서판 비율을 맞춘다.
  // 쪽 전체가 화면에 들어오게 종이 폭을 비율에 맞춘다(style.css .board-canvas 의 --ar)
  function setRatio(a) { canvas.style.setProperty('--ar', String(a)); board.setAspect?.(a); }
  // 자료 상태: 늦으면 '불러오는 중', 못 받으면 '다시 받기'. 학생 화면 상태는 접속 신호로 선생님 좌석표에 알린다(아스트라 D2 Q5)
  const viewText = h('p', {}), again = h('button', { class: 'btn-primary', type: 'button', onclick: () => { bgKey = ''; loadBackground(); } }, '다시 받기');
  const viewBox = h('div', { class: 'view-state', role: 'status', hidden: true }, viewText, again);
  wrap.append(viewBox);
  let viewTimer = 0;
  function setView(v) {
    clearTimeout(viewTimer);
    const was = ctx.view; ctx.view = v;
    again.hidden = v !== 'fail';
    viewText.textContent = v === 'fail' ? '자료를 받지 못했어요.' : '자료를 불러오는 중이에요.';
    if (v === 'loading') viewTimer = setTimeout(() => { if (ctx.view === 'loading') viewBox.hidden = false; }, 700); else viewBox.hidden = v === 'ok';
    if ((v === 'fail') !== (was === 'fail')) ctx.onView?.();   // 못 받거나 다시 받았을 때만 바로 알린다
  }
  const pageCache = new Map();   // 쪽 번호 → 그림(Blob). 쪽 번호는 한 수업 안에서 바뀌지 않는다
  async function loadBackground() {
    // 빈 수업의 1쪽과 자료를 띄운 1쪽은 번호가 같다. 공개 여부까지 비교해야 자료를 올린 뒤 그림을 받는다
    const open = Array.isArray(lesson?.revealed) && lesson.revealed.includes(page);
    const key = `${lid}:${page}:${open}`;
    if (key === bgKey) return;
    if (bgKey) bgFails = 0;   // 다른 쪽으로 넘어왔다(다시 받기는 bgKey 를 비우고 부른다)
    bgKey = key;
    const gen = ++bgGen;
    // 새 그림이 올 때까지 앞 쪽 그림을 남기지 않는다(새 쪽 판서가 앞 쪽 자료 위에 겹쳐 보임). 비율은 새 그림이 올 때 맞춘다
    board.setBackground(null);
    if (bgUrl) { URL.revokeObjectURL(bgUrl); bgUrl = ''; }
    let blob = null;
    setView(open ? 'loading' : 'ok');
    if (open) try {
      // 한 번 받은 쪽 그림은 이 화면에 두고 다시 쓴다(감사 F-1: 쪽을 넘길 때마다 서버를 거치던 것). 많아야 40장
      if (pageCache.has(page)) blob = pageCache.get(page);
      else if (typeof api.pageBlob === 'function') {
        blob = await api.pageBlob(lid, page);
        if (blob) { pageCache.set(page, blob); if (pageCache.size > 40) pageCache.delete(pageCache.keys().next().value); }
      }
      else if (typeof api.pageUrl === 'function' && typeof api.fetchBlob === 'function') blob = await api.fetchBlob(api.pageUrl(lid, page));
    } catch (e) { if (e?.status && e.status !== 404) console.warn('[lesson] 쪽 그림', e); blob = null;
      if (isRetry(e) || e.status === 429) setTimeout(() => { if (gen === bgGen && !destroyed) { bgKey = ''; loadBackground(); } }, Math.min(30000, 3000 * 2 ** bgFails++)); }   // 끊김이면 잠시 뒤 다시. 3초에서 두 배씩 최대 30초(F-7 과 같은 까닭)
    if (gen !== bgGen || destroyed) return;   // 그사이 쪽이 바뀜
    if (!blob) { setRatio(0.75); if (open) setView('fail'); return; }
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      if (gen !== bgGen || destroyed) { URL.revokeObjectURL(url); return; }
      bgUrl = url;
      if (img.naturalWidth > 0) setRatio(img.naturalHeight / img.naturalWidth);
      board.setBackground(img); bgFails = 0; setView('ok');
    };
    img.onerror = () => { URL.revokeObjectURL(url); if (gen === bgGen) setView('fail'); };
    img.src = url;
  }
  function onDenied(e, kind) { if (kind === 'other') toast('실시간 연결이 잠깐 끊겼어요.'); }

  // 띄우기 사본(모두)
  api.watchQuery(`class_lessons/${lid}/shown`, {}, docs => { shownList = docs; render(); }, onDenied)
    .then(off => { if (destroyed) off?.(); else offShown = off; }).catch(() => {});

  const offLesson = ctx.onLesson(l => {
    lesson = l;
    const p = drawPage(l);
    const wasMine = mine;
    mine = !isT && l.mode === 'mine' && !!ctx.sid;
    // 모드가 바뀌면 진행 중 획을 취소하고 이전 범위의 임시 선을 화면에서 뺀다(D-T02-2). 범위는 획 시작 때 고정되므로 보내는 중인 것은 원래 범위로 간다
    if (wasMine !== mine) board.cancelStroke?.();
    // 쪽이 바뀌면 진행 중 획도 버린다(다른 쪽 자료 위에 그려지지 않게). 쪽 번호는 단계에 고정된 pageNo
    if (p !== page) { board.cancelStroke?.(); page = p; epoch = 0; board.setPage(page, epoch); }
    const locked = !isT && !!l.locks?.draw;
    board.setLocked(locked); lockNote.hidden = !locked;
    clearBtn.hidden = !isT && !mine;
    resubscribe();
    loadBackground();
  });
  if (!lesson) { resubscribe(); loadBackground(); }

  return {
    destroy() {
      destroyed = true; clearTimeout(viewTimer);
      offLesson?.();
      for (const off of [offMain, offPage, offShown]) try { off?.(); } catch { /* 무시 */ }
      if (bgUrl) { URL.revokeObjectURL(bgUrl); bgUrl = ''; }
      board.destroy();
    }
  };
}

// ---- 좌석표(교사) ----
async function mountSeats(el, ctx) {
  const S = await import('./seats.js');
  const { api, lid, room } = ctx;
  const head = h('div', { class: 'muted small seats-summary mb-2' });
  const grid = h('div');
  el.replaceChildren(head, grid);
  let people = {}, hands = [], nicks = {};
  const offs = [];
  // 학생 풀이 보기(각자 그리기): 학생들 판서를 12칸씩 한꺼번에
  let monitor = null;
  const showSid = async sid => { await api.showStudent(lid, sid, drawPage(ctx.lesson)); await api.lessonState(lid, { shownSid: sid }); };
  const hideSid = async () => { await api.hideStudent(lid); await api.lessonState(lid, { shownSid: '' }); };
  const watchBtn = h('button', { class: 'btn-plain watch-btn', type: 'button' }, '학생 풀이 보기');
  // 활동 결과: 질문에 낸 답과 그린 양
  let act = null, answered = new Set();
  const actBtn = h('button', { class: 'btn-plain watch-btn', type: 'button' }, '활동 결과');
  actBtn.addEventListener('click', async () => {
    try { const { openActivity } = await import('./activity.js'); act?.close(); act = openActivity({ lid, seats: Number(room.seats) || 0, api, getPeople: () => people, getNicks: () => nicks }); }
    catch (e) { toast(errText(e)); }
  });
  // 지금 질문에 답한 번호(teacher-question.js 가 3초마다 알린다): 좌석에 '냄' 표시
  const onAnswered = e => { answered = new Set(e.detail || []); draw(); };
  window.addEventListener('class:answered', onAnswered);
  el.prepend(h('div', { class: 'watch-row' }, watchBtn, actBtn));
  watchBtn.addEventListener('click', async () => {
    try {
      const { openMonitor } = await import('./monitor.js');
      monitor?.close(); monitor = openMonitor({ lid, rid: ctx.rid, seats: Number(room.seats) || 0, api, getLesson: () => ctx.lesson, onLesson: ctx.onLesson, onShow: (no, sid) => showSid(sid), onHide: hideSid });
    } catch (e) { toast(errText(e)); }
  });
  // 학생 화면은 저절로 따라오지만 쪽 소식은 1분에 한 번 온다. 쪽을 넘긴 뒤 새 소식이 오기 전에는 '다른 쪽'으로 세지 않는다
  let pageNow = null, seenAtTurn = {};
  function current() {
    const p = ctx.lesson ? drawPage(ctx.lesson) : null;
    if (p !== pageNow) { pageNow = p; seenAtTurn = Object.fromEntries(Object.entries(people).map(([no, d]) => [no, d.seenAt])); }
    return Object.fromEntries(Object.entries(people).map(([no, d]) => [no, seenAtTurn[no] === d.seenAt ? { ...d, page: null } : d]));
  }
  function draw() {
    const { summary } = S.renderSeats(grid, { seats: Number(room.seats) || 0, people: current(), hands, nicks, answered, teacherPage: ctx.lesson ? drawPage(ctx.lesson) : null });
    head.textContent = `접속 ${summary.online}명` + (summary.alerts ? `, 살펴볼 학생 ${summary.alerts}명` : '') + (summary.hands ? `, 신호 ${summary.hands}명` : '');
  }
  const denied = (e, kind) => { if (kind === 'other') toast('좌석표 연결이 잠깐 끊겼어요.'); };
  offs.push(await api.watchQuery(`class_lessons/${lid}/people`, {}, docs => {
    people = {}; for (const d of docs) people[d.no || d.id] = d; draw();
  }, denied));
  offs.push(await api.watchQuery(`class_lessons/${lid}/hands`, {}, docs => { hands = docs.map(d => ({ no: d.no, at: d.at, signal: d.signal || 'hand' })); draw(); }, denied));
  offs.push(await api.watchQuery(`class_rooms/${ctx.rid}/seats`, {}, docs => {
    nicks = {}; for (const d of docs) nicks[d.id] = d.nick || ''; draw();
  }, denied));
  offs.push(ctx.onLesson(() => draw()));
  const tick = setInterval(draw, 15000);   // 90초 끊김 판정은 시간이 흐르며 바뀐다
  // 칸을 누르면 할 일을 고르는 작은 창(누르자마자 내보내기를 묻지 않는다)
  const menu = h('dialog', { class: 'seat-menu' });
  el.append(menu);
  grid.addEventListener('click', ev => {
    const b = ev.target.closest('[data-no]'); if (!b) return;
    const no = Number(b.dataset.no), p = people[no], l = ctx.lesson || {}, shown = !!p?.sid && l.shownSid === p.sid;
    const act = (label, cls, fn) => h('button', { class: cls, type: 'button', onclick: async () => { menu.close(); try { await fn(); } catch (e) { toast(errText(e)); } } }, label);
    menu.replaceChildren(h('h2', {}, `${no}번 ${nicks[no] || ''}`),
      l.mode !== 'mine' || !p?.sid ? '' : shown
        ? act('판서 띄우기 내리기', 'btn-plain', hideSid)
        : act('이 학생 판서를 모두에게 띄우기', 'btn-primary', () => showSid(p.sid)),
      act('수업에서 내보내기', 'btn-warn', async () => {
        if (!window.confirm(`${no}번을 수업에서 바로 내보낼까요? 이 코드로는 24시간 동안 들어올 수 없어요.`)) return;
        await api.kickSeat(ctx.rid, no); toast(`${no}번을 내보냈어요.`);
      }),
      h('button', { class: 'btn-plain', type: 'button', onclick: () => menu.close() }, '닫기'));
    menu.showModal();
  });
  draw();
  return { destroy() { monitor?.close(); act?.close(); window.removeEventListener('class:answered', onAnswered); clearInterval(tick); for (const off of offs) try { off?.(); } catch { /* 무시 */ } } };
}

// ---- 학생 아래 막대: 접속 신호와 손들기 ----
async function mountStudentBar(el, ctx) {
  const S = await import('./seats.js');
  const { api, lid } = ctx;
  const path = `/lessons/${encodeURIComponent(lid)}`;
  const hb = S.startHeartbeat({
    send: body => api.studentCall('POST', `${path}/heartbeat`, body),
    beaconUrl: `/api${path}/heartbeat`,
    pass: api.passValue(),
    getPage: () => drawPage(ctx.lesson),
    getExtra: () => (ctx.view === 'fail' ? { noImg: true } : {}),
    onDenied: () => ctx.denied?.()
  });
  ctx.onView = () => hb.beat();
  let signal = 'none', pending = '', sending = false, clearAfterSend = false, page = drawPage(ctx.lesson);
  const choices = [
    ['hand', '손들기', '손 내리기'],
    ['done', '다 했어요', '완료 신호 취소'],
    ['help', '도와주세요', '도움 신호 취소']
  ];
  const buttons = new Map();
  const paint = () => {
    for (const [kind, label, cancel] of choices) {
      const b = buttons.get(kind), active = signal === kind;
      b.textContent = active ? cancel : label;
      b.disabled = sending;
      b.setAttribute('aria-pressed', String(active));
      b.classList.toggle('btn-primary', active || kind === 'hand' && !active);
      b.classList.toggle('btn-plain', !active && kind !== 'hand');
    }
  };
  const sendSignal = async next => {
    if (sending) { if (next === 'none') clearAfterSend = true; return; }
    sending = true; pending = next; paint();
    try {
      const r = await api.studentCall('POST', `${path}/hand`, { signal: next });
      signal = r.signal || next;
    } catch (e) { toast(errText(e)); }
    finally {
      sending = false; pending = ''; paint();
      if (clearAfterSend) { clearAfterSend = false; if (signal !== 'none') sendSignal('none'); }
    }
  };
  for (const [kind, label] of choices) {
    const b = h('button', { class: `btn-${kind === 'hand' ? 'primary' : 'plain'} hand-btn`, type: 'button', 'aria-pressed': 'false' }, label);
    buttons.set(kind, b);
    b.addEventListener('click', () => sendSignal(signal === kind ? 'none' : kind));
  }
  const offs = [];
  if (ctx.sid) offs.push(await api.watchDoc(`class_lessons/${lid}/hands/${ctx.sid}`, d => { signal = d?.signal || (d ? 'hand' : 'none'); paint(); }, () => {}));
  offs.push(ctx.onLesson(l => {
    const nextPage = drawPage(l);
    if (nextPage !== page) {
      page = nextPage;
      if (signal !== 'none' || (pending && pending !== 'none')) sendSignal('none');
    }
  }));
  el.replaceChildren(h('div', { class: 'row', role: 'group', 'aria-label': '선생님에게 알리기' }, ...buttons.values()));
  paint();
  return { destroy() { hb.stop(); for (const off of offs) try { off?.(); } catch { /* 무시 */ } } };
}

// 선생님 수업 끝내기를 한 함수로: 닫기 단추의 응답과 구독의 '끝남'이 겹쳐도 정리, 알림, 요약 화면은 한 번만(R4-17)
//   begin() 닫기 요청을 보냄, fail() 닫기 실패, closed() 닫기 성공, seen() 구독이 끝난 수업을 봄
export function teacherEnd({ cleanup, toast, onExit }) {
  let closing = false, done = false;
  const finish = msg => { if (done) return; done = true; cleanup(); toast(msg); onExit?.(); };
  return {
    begin() { closing = true; },
    fail() { closing = false; },
    closed() { finish('수업을 닫았어요.'); },
    seen() { finish(closing ? '수업을 닫았어요.' : '다른 창에서 수업을 닫았어요.'); }
  };
}

export function mountLesson({ role, room, lid, no, sid, api, onExit }) {
  const isT = role === 'teacher';
  const tEnd = teacherEnd({ cleanup: () => cleanup(), toast, onExit });
  const board = h('div', { class: 'board', 'aria-label': '판서' });
  const seatsEl = isT ? h('div', { class: 'seats-box' }) : null;
  const side = isT ? h('aside', { class: 'side', 'aria-label': '학생' }, seatsEl) : null;   // 위쪽에 runbar.js 가 질문 판을 넣는다
  const bar = h('div', { class: 'lesson-bar' });
  const sbar = isT ? null : h('div', { class: 'student-bar' });
  const overlay = h('div', { class: 'overlay', hidden: true }, h('div', { class: 'center' }, h('img', { class: 'jjumi', src: '/assets/theme/jjumi-look.svg', alt: '' }), h('p', { class: 'big-note' }, '선생님을 봐 주세요'), h('p', { class: 'muted' }, '잠시 화면이 멈춰요.')));

  const ctx = {
    role, rid: room.rid, room, lid, no, sid, api,
    get lesson() { return current; },
    onLesson(fn) { listeners.add(fn); if (current) fn(current); return () => listeners.delete(fn); },
    denied: () => { if (!isT) ended(true); }   // 심장 박동이 401, 403 이면(내보냄, 번호 넘김) 바로 끝낸다
  };

  // ---- 위 막대 ----
  const gone = new AbortController();   // 화면을 정리할 때 문서에 건 처리기도 함께 뗀다
  const status = h('span', { class: 'muted small' });
  if (isT) {
    const toggle = (label, key, sub) => {
      const b = h('button', { class: 'btn-plain toggle', type: 'button', 'aria-pressed': 'false' }, label);
      b.addEventListener('click', async () => {
        const on = b.getAttribute('aria-pressed') !== 'true';
        try { await api.lessonState(lid, sub ? { [key]: { ...(current?.[key] || {}), [sub]: on } } : { [key]: on }); }
        catch (e) { toast(errText(e)); }
      });
      ctx.onLesson(l => b.setAttribute('aria-pressed', String(!!(sub ? l?.[key]?.[sub] : l?.[key]))));
      return b;
    };
    const mode = h('button', { class: 'btn-plain', type: 'button' }, '각자 그리기로');
    mode.addEventListener('click', async () => {
      const next = current?.mode === 'mine' ? 'shared' : 'mine';
      try { await api.lessonState(lid, { mode: next }); } catch (e) { toast(errText(e)); }
    });
    ctx.onLesson(l => { mode.textContent = l?.mode === 'mine' ? '함께 그리기로' : '각자 그리기로'; });
    const close = h('button', { class: 'btn-ghost', type: 'button' }, '수업 닫기');
    close.addEventListener('click', async () => {
      if (!window.confirm('수업을 닫을까요? 닫으면 학생은 이 수업에 더 쓰거나 볼 수 없어요.')) return;
      tEnd.begin();
      try { await api.closeLesson(lid); } catch (e) { tEnd.fail(); toast(errText(e)); return; }
      tEnd.closed();
    });
    // 자주 쓰는 것만 밖에: 과목 탭(runbar.js 가 채움), 모두 주목. 나머지는 더 보기
    const more = h('details', { class: 'more' }, h('summary', { class: 'btn-plain' }, '더 보기'),
      h('div', { class: 'more-box' }, toggle('판서 잠금', 'locks', 'draw'), mode, h('div', { class: 'more-slot' }), status, close));
    more.addEventListener('click', e => { if (e.target.closest('.more-box button')) more.open = false; });
    document.addEventListener('click', e => { if (more.open && !more.contains(e.target)) more.open = false; }, { signal: gone.signal });
    bar.append(h('strong', { class: 'room-name' }, room.name), h('div', { class: 'tabs-slot' }), toggle('모두 주목', 'attention'), more);
  } else {
    const leave = h('button', { class: 'btn-plain', type: 'button' }, '나가기');
    leave.addEventListener('click', () => { if (window.confirm('나갈까요? 다시 들어오려면 코드를 넣어야 해요.')) { cleanup(); onExit?.(); } });
    bar.append(h('strong', {}, `${no}번`), h('span', { class: 'spacer' }), leave);

  }

  // 선생님: 왼쪽 수업 내용(runbar.js 가 채움), 가운데 자료, 오른쪽 좌석표
  const body = isT
    ? h('div', { class: 'lesson-body teach' }, h('aside', { class: 'contents', 'aria-label': '수업 내용' }), h('div', { class: 'lesson-center' }, board), side)
    : h('div', { class: 'lesson-body student' }, board, sbar);
  show(h('div', { class: 'lesson' }, bar, body, overlay), { wide: true, kid: !isT });
  topRight();

  // ---- 수업 문서 듣기 ----
  // 저절로 닫히기 15분 전과 5분 전에 선생님께 알린다
  let closeAt = 0, warned = 99;
  const warn = isT ? setInterval(() => {
    const left = Math.ceil((closeAt - Date.now()) / 60000), step = left <= 5 ? 5 : left <= 15 ? 15 : 99;
    if (closeAt && left > 0 && step < warned) { warned = step; toast(`${left}분 뒤 수업이 저절로 닫혀요. 이어 하려면 닫고 새로 열어 주세요.`); }
  }, 20000) : 0;
  let off = null, closed = false, done = false;   // done: 화면을 정리했음. 그 뒤 늦게 열린 구독과 모듈은 바로 닫는다(F-8)
  const parts = [];
  const add = async (el, mount, label) => {
    if (done) return;
    const p = await plug(el, mount, ctx, label);
    if (done) { try { p?.destroy?.(); } catch { /* 무시 */ } } else parts.push(p);
  };
  (async () => {
    try {
      const f = await api.watchDoc(`class_lessons/${lid}`, l => {
        if (done) return;
        current = l;
        if (!l) return;
        status.textContent = l.closeAt ? `${kstText(l.closeAt)}에 저절로 닫혀요` : '';
        closeAt = l.closeAt || 0;
        overlay.hidden = isT || !l.attention;
        // 다른 창(다른 기기)에서 닫은 수업: 선생님 창도 요약으로 넘긴다(R4-2: 무엇을 눌러도 '수업이 끝났습니다'만 나왔다)
        if (l.status === 'ended') { if (isT) tEnd.seen(); else ended(); }
        for (const fn of listeners) { try { fn(l); } catch { /* 모듈 오류는 틀을 멈추지 않는다 */ } }
      }, (e, kind) => {
        if (done) return;
        if (kind === 'other') { toast('실시간 연결이 잠깐 끊겼어요.'); return; }
        // 읽기가 막힘: 수업이 닫혔거나 내보내졌거나 토큰이 끝남(설계서 5-3)
        if (!isT) ended(true);
      });
      if (done) f?.(); else off = f;
    } catch (e) { toast(errText(e)); }
    await add(board, mountBoard, '판서');
    if (isT) await add(seatsEl, mountSeats, '좌석표');
    else await add(sbar, mountStudentBar, '손들기');
  })();

  function ended(denied) {
    if (closed) return; closed = true;
    cleanup();
    if (denied) ctx.onDenied?.();
    onExit?.(denied ? 'denied' : 'ended');
  }
  function cleanup() {
    gone.abort(); clearInterval(warn);
    if (done) return; done = true;
    try { off?.(); } catch { /* 무시 */ }
    for (const p of parts) try { p?.destroy?.(); } catch { /* 무시 */ }
    listeners.clear(); current = null;
  }
  return { cleanup };
}
