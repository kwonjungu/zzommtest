// 수업 화면 틀(교사와 학생 같이 씀). 판서(줄 D, draw.js 의 createBoard)와 좌석표(줄 E, seats.js 의 renderSeats,
// startHeartbeat)를 이 파일의 접착 코드(mountBoard, mountSeats, mountStudentBar)로 붙인다.
// 두 모듈을 불러오지 못해도 틀은 뜨고 그 자리에 안내만 보인다.
//   ctx = { role:'teacher'|'student', rid, lid, no?, sid?, room, lesson(지금 수업 문서), api(이 앱의 api.js), onLesson(fn) }
import { h, show, toast, topRight, kstText, errText } from './ui.js';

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
  const { PALETTE } = await import('./shapes.js');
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
  let bgKey = '', bgUrl = '';  // 바탕 쪽 그림(자료). 불러오는 중에 쪽이 바뀌면 늦게 온 그림은 버린다

  // 묶음의 범위는 그린 순간 값(meta.scope)으로 보낸다. 지금 mine 값을 쓰면 모드가 바뀌는 사이 각자 획이 함께로 갈 수 있다(D-T01-3).
  let lastModeNote = 0;   // 그리기 방식 바뀜 안내를 짧은 시간에 여러 번 띄우지 않게
  const send = async (list, meta = {}) => {
    const body = { strokes: list, mine: meta.scope === 'mine' };
    try {
      return isT ? await api.teacherPost(`/lessons/${encodeURIComponent(lid)}/strokes`, body)
        : await api.studentCall('POST', `/lessons/${encodeURIComponent(lid)}/strokes`, body);
    } catch (e) {
      if (e.code === 'stale_epoch' && Number.isInteger(e.extra?.epoch)) { epoch = e.extra.epoch; board.setPage(page, epoch); }
      throw isRetry(e) ? Object.assign(e, { retry: true }) : e;
    }
  };
  const board = D.createBoard({ canvas, send, page, epoch, aspect: 0.75, getScope: () => (mine ? 'mine' : 'shared'),
    onError: e => {
      if (e?.code === 'stale_epoch') return;
      // 모드가 바뀐 뒤 늦게 도착한 각자 획은 서버가 받지 않는다(409 wrong_mode). 학생에게 부드럽게 한 번만 알린다(T1-F)
      if (e?.code === 'wrong_mode') { const t = Date.now(); if (t - lastModeNote > 5000) { lastModeNote = t; toast('선생님이 그리기 방식을 바꿨어요. 다시 그려 주세요.'); } return; }
      toast(errText(e));
    } });

  // 도구 막대: 펜 3색, 형광펜 3색, 도형 6종, 모눈, 채우기, 쪽 지우기
  let cur = null;
  const pick = (btn, t) => { cur?.setAttribute('aria-pressed', 'false'); btn.setAttribute('aria-pressed', 'true'); cur = btn; board.setTool(t); };
  const tbtn = (label, t, swatch = '') => {   // swatch: 판서 팔레트 색(데이터라 색만 style 로)
    const b = h('button', { class: 'btn-plain tool' + (swatch ? ' tool-swatch' : ''), type: 'button', 'aria-pressed': 'false', title: label, ...(swatch ? { style: `color:${swatch}` } : {}) }, label);
    b.addEventListener('click', () => pick(b, t));
    return b;
  };
  const penBtns = PALETTE.pen.map(c => tbtn('●', { tool: 'pen', color: c, w: 0.004 }, c));
  const hlBtns = PALETTE.hl.map(c => tbtn('▬', { tool: 'hl', color: c, w: 0.01 }, c));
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
  const clearBtn = h('button', { class: 'btn-ghost tool', type: 'button' }, '쪽 지우기');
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
  tools.append(...penBtns, ...hlBtns, h('span', { class: 'tool-sep', 'aria-hidden': 'true' }), ...shapeBtns, h('span', { class: 'tool-sep', 'aria-hidden': 'true' }), gridBtn, fillBtn, clearBtn, lockNote);
  pick(penBtns[2], { tool: 'pen', color: PALETTE.pen[2], w: 0.004 });
  penBtns.forEach((b, i) => b.addEventListener('click', () => { shapeColor = PALETTE.pen[i]; }));   // 도형은 마지막에 고른 펜 색으로

  function render() {
    // 띄운 학생 판서(shown)는 띄운 그 쪽에서만 보인다(다른 쪽 자료 위에 겹치지 않게, C-T03-4). 세대는 지금 화면 세대로 맞춰 보인다
    const extra = shownList.filter(s => (Number(s.page) || 1) === page).map(s => ({ ...s, epoch }));
    // 옛 세대 선(쪽을 지운 뒤 아직 지워지는 중인 선)은 그리지 않는다(감사 4차 M1)
    const cur = mainList.filter(s => (Number(s.epoch) || 0) === epoch);
    board.setStrokes([...cur, ...extra]);
  }
  // 구독 열쇠를 견줘 늦게 도착한 해제 함수는 바로 부른다(감사 F-8: SDK 로드 중 쪽이 두 번 바뀌면 옛 구독이 수업 끝까지 남던 것)
  const keep = (key, off, set) => { if (key !== sub || destroyed) { try { off?.(); } catch { /* 무시 */ } return; } set(off); };
  let destroyed = false;
  function resubscribe() {
    const key = `${mine ? 'mine' : 'shared'}:${page}`;
    if (key === sub) return;
    sub = key;
    try { offMain?.(); } catch { /* 무시 */ }
    try { offPage?.(); } catch { /* 무시 */ }
    offMain = offPage = null;
    mainList = []; render();
    const coll = mine ? `class_lessons/${lid}/mine/${ctx.sid}/strokes` : `class_lessons/${lid}/strokes`;
    api.watchQuery(coll, { where: [['page', '==', page]] }, docs => { if (key === sub) { mainList = docs; render(); } }, onDenied)
      .then(off => keep(key, off, f => { offMain = f; })).catch(e => toast(errText(e)));
    // 쪽 지우기 세대: 함께 쪽은 pages, 각자 쪽은 mine/{sid}/pages 를 구독한다(감사 1차 F8 남은 부분 — 각자 쪽을 지운 뒤 새로 고쳐도 지금 세대 선이 보이게)
    const pageDoc = mine ? `class_lessons/${lid}/mine/${ctx.sid}/pages/p${page}` : `class_lessons/${lid}/pages/p${page}`;
    api.watchDoc(pageDoc, d => {
      if (key !== sub) return;
      const e = Number(d?.epoch) || 0;
      if (e !== epoch) { epoch = e; board.setPage(page, epoch); render(); }
    }, onDenied).then(off => keep(key, off, f => { offPage = f; })).catch(() => {});
  }

  // ---- 바탕 쪽 그림(자료) ----
  // 서버 GET /api/lessons/:lid/pages/:pageNo (MVP-CONTRACT, 줄 B). 통합 담당이 api.pageBlob(lid, pageNo) 를 주면 그것을 쓰고,
  // 없으면 api.pageUrl(lid, pageNo) 주소를 출입 머리(교사 Bearer, 학생 X-Class-Pass) 붙여 받는 api.fetchBlob 을 쓴다. 둘 다 없으면 흰 바탕.
  // 404(그 쪽에 자료 없음, 빈 판서 쪽)는 흰 바탕. 그림의 실제 비율로 판서판 비율을 맞춘다.
  async function loadBackground() {
    const key = `${lid}:${page}`;
    if (key === bgKey) return;
    bgKey = key;
    let blob = null;
    try {
      if (typeof api.pageBlob === 'function') blob = await api.pageBlob(lid, page);
      else if (typeof api.pageUrl === 'function' && typeof api.fetchBlob === 'function') blob = await api.fetchBlob(api.pageUrl(lid, page));
    } catch (e) { if (e?.status && e.status !== 404) console.warn('[lesson] 쪽 그림', e); blob = null; }
    if (key !== bgKey || destroyed) return;   // 그사이 쪽이 바뀜
    if (bgUrl) { URL.revokeObjectURL(bgUrl); bgUrl = ''; }
    if (!blob) { board.setBackground(null); board.setAspect?.(0.75); return; }
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      if (key !== bgKey || destroyed) { URL.revokeObjectURL(url); return; }
      bgUrl = url;
      if (img.naturalWidth > 0) board.setAspect?.(img.naturalHeight / img.naturalWidth);
      board.setBackground(img);
    };
    img.onerror = () => { URL.revokeObjectURL(url); if (key === bgKey) board.setBackground(null); };
    img.src = url;
  }
  function onDenied(e, kind) { if (kind === 'other') toast('실시간 연결이 잠깐 끊겼어요.'); }

  // 띄우기 사본(모두)
  api.watchQuery(`class_lessons/${lid}/shown`, {}, docs => { shownList = docs; render(); }, onDenied)
    .then(off => { offShown = off; }).catch(() => {});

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
      destroyed = true;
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
  function draw() {
    const { summary } = S.renderSeats(grid, { seats: Number(room.seats) || 0, people, hands, nicks, teacherPage: ctx.lesson ? drawPage(ctx.lesson) : null });
    head.textContent = `접속 ${summary.online}명` + (summary.alerts ? `, 살펴볼 학생 ${summary.alerts}명` : '') + (summary.hands ? `, 손 ${summary.hands}명` : '');
  }
  const denied = (e, kind) => { if (kind === 'other') toast('좌석표 연결이 잠깐 끊겼어요.'); };
  offs.push(await api.watchQuery(`class_lessons/${lid}/people`, {}, docs => {
    people = {}; for (const d of docs) people[d.no || d.id] = d; draw();
  }, denied));
  offs.push(await api.watchQuery(`class_lessons/${lid}/hands`, {}, docs => { hands = docs.map(d => ({ no: d.no, at: d.at })); draw(); }, denied));
  offs.push(await api.watchQuery(`class_rooms/${ctx.rid}/seats`, {}, docs => {
    nicks = {}; for (const d of docs) nicks[d.id] = d.nick || ''; draw();
  }, denied));
  offs.push(ctx.onLesson(() => draw()));
  const tick = setInterval(draw, 15000);   // 90초 끊김 판정은 시간이 흐르며 바뀐다
  // 칸을 누르면: 띄우기(각자 그리기 때), 내보내기
  grid.addEventListener('click', async ev => {
    const b = ev.target.closest('[data-no]'); if (!b) return;
    const no = Number(b.dataset.no), p = people[no];
    const l = ctx.lesson || {};
    if (l.mode === 'mine' && p?.sid) {
      if (l.shownSid === p.sid) {
        if (window.confirm(`${no}번 판서 띄우기를 내릴까요?`)) {
          try { await api.hideStudent(lid); await api.lessonState(lid, { shownSid: '' }); } catch (e) { toast(errText(e)); }
        }
        return;
      }
      if (window.confirm(`${no}번 판서를 모두에게 띄울까요?`)) {
        try { await api.showStudent(lid, p.sid, drawPage(l)); await api.lessonState(lid, { shownSid: p.sid }); }
        catch (e) { toast(errText(e)); }
        return;
      }
    }
    if (window.confirm(`${no}번을 수업에서 바로 내보낼까요? 이 코드로는 24시간 동안 들어올 수 없어요.`)) {
      try { await api.kickSeat(ctx.rid, no); toast(`${no}번을 내보냈어요.`); } catch (e) { toast(errText(e)); }
    }
  });
  draw();
  return { destroy() { clearInterval(tick); for (const off of offs) try { off?.(); } catch { /* 무시 */ } } };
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
    getPage: () => drawPage(ctx.lesson)
  });
  let up = false;
  const hand = h('button', { class: 'btn-primary hand-btn', type: 'button' }, '✋ 손들기');
  hand.addEventListener('click', async () => {
    hand.disabled = true;
    try { await api.studentCall('POST', `${path}/hand`, { up: !up }); }
    catch (e) { toast(errText(e)); }
    finally { hand.disabled = false; }
  });
  const setUp = v => { up = v; hand.textContent = up ? '손 내리기' : '✋ 손들기'; };
  const offs = [];
  if (ctx.sid) offs.push(await api.watchDoc(`class_lessons/${lid}/hands/${ctx.sid}`, d => setUp(!!d), () => {}));
  el.replaceChildren(h('div', { class: 'row' }, hand, h('span', { class: 'muted small' }, '채팅은 다음 단계에서 열려요.')));
  return { destroy() { hb.stop(); for (const off of offs) try { off?.(); } catch { /* 무시 */ } } };
}

export function mountLesson({ role, room, lid, no, sid, api, onExit }) {
  const isT = role === 'teacher';
  const board = h('div', { class: 'board', 'aria-label': '판서' });
  const side = isT ? h('aside', { class: 'side', 'aria-label': '좌석표' }) : null;
  const bar = h('div', { class: 'lesson-bar' });
  const sbar = isT ? null : h('div', { class: 'student-bar' });
  const overlay = h('div', { class: 'overlay', hidden: true }, h('div', { class: 'center' }, h('p', { class: 'big-note' }, '선생님을 봐 주세요'), h('p', { class: 'muted' }, '잠시 화면이 멈춰요.')));

  const ctx = {
    role, rid: room.rid, room, lid, no, sid, api,
    get lesson() { return current; },
    onLesson(fn) { listeners.add(fn); if (current) fn(current); return () => listeners.delete(fn); }
  };

  // ---- 위 막대 ----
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
      try { await api.closeLesson(lid); toast('수업을 닫았어요.'); cleanup(); onExit?.(); } catch (e) { toast(errText(e)); }
    });
    bar.append(h('strong', {}, room.name), status, h('span', { class: 'spacer' }),
      toggle('모두 주목', 'attention'), toggle('판서 잠금', 'locks', 'draw'), mode, close);
  } else {
    const leave = h('button', { class: 'btn-plain', type: 'button' }, '나가기');
    leave.addEventListener('click', () => { if (window.confirm('나갈까요? 다시 들어오려면 코드를 넣어야 해요.')) { cleanup(); onExit?.(); } });
    bar.append(h('strong', {}, `${no}번`), status, h('span', { class: 'spacer' }), leave);

  }

  const body = h('div', { class: 'lesson-body' + (isT ? '' : ' student') }, board, isT ? side : sbar);
  show(h('div', { class: 'lesson' }, bar, body, overlay), { wide: true, kid: !isT });
  topRight();

  // ---- 수업 문서 듣기 ----
  let off = null, closed = false;
  const parts = [];
  (async () => {
    try {
      off = await api.watchDoc(`class_lessons/${lid}`, l => {
        current = l;
        if (!l) return;
        status.textContent = l.closeAt ? `${kstText(l.closeAt)}에 저절로 닫혀요` : '';
        overlay.hidden = isT || !l.attention;
        if (l.status === 'ended' && !isT) ended();
        for (const fn of listeners) { try { fn(l); } catch { /* 모듈 오류는 틀을 멈추지 않는다 */ } }
      }, (e, kind) => {
        if (kind === 'other') { toast('실시간 연결이 잠깐 끊겼어요.'); return; }
        // 읽기가 막힘: 수업이 닫혔거나 내보내졌거나 토큰이 끝남(설계서 5-3)
        if (!isT) ended(true);
      });
    } catch (e) { toast(errText(e)); }
    parts.push(await plug(board, mountBoard, ctx, '판서'));
    if (isT) parts.push(await plug(side, mountSeats, ctx, '좌석표'));
    else parts.push(await plug(sbar, mountStudentBar, ctx, '손들기'));
  })();

  function ended(denied) {
    if (closed) return; closed = true;
    cleanup();
    if (denied) ctx.onDenied?.();
    onExit?.(denied ? 'denied' : 'ended');
  }
  function cleanup() {
    try { off?.(); } catch { /* 무시 */ }
    for (const p of parts) try { p?.destroy?.(); } catch { /* 무시 */ }
    listeners.clear(); current = null;
  }
  return { cleanup };
}
