// 수업 화면 틀(교사와 학생 같이 씀). 판서(줄 D, draw.js)와 좌석표(줄 E, seats.js)는 동적으로 불러 끼운다.
// 두 모듈이 아직 없거나 실패해도 틀은 뜨고 그 자리에 안내만 보인다.
//
// 끼우는 약속(줄 D, E 와 맞출 것): 모듈이 mount(el, ctx) 를 내보내고 { destroy() } 를 돌려준다(없으면 default 함수).
//   ctx = { role:'teacher'|'student', rid, lid, no?, sid?, lesson(지금 수업 문서), api(이 앱의 api.js), onLesson(fn) 수업 문서 바뀜 구독 }
import { h, show, toast, topRight, kstText, errText } from './ui.js';

const listeners = new Set();
let current = null;   // 지금 수업 문서

async function plug(el, file, ctx, label) {
  el.replaceChildren(h('div', { class: 'placeholder' }, `${label}을 불러오는 중…`));
  try {
    const mod = await import(file);
    const mount = mod.mount || mod.default;
    if (typeof mount !== 'function') throw new Error('mount 없음');
    el.replaceChildren();
    return (await mount(el, ctx)) || null;
  } catch (e) {
    el.replaceChildren(h('div', { class: 'placeholder' }, `${label}은 아직 준비 중이에요.`));
    return null;
  }
}

export function mountLesson({ role, room, lid, no, sid, api, onExit }) {
  const isT = role === 'teacher';
  const board = h('div', { class: 'board', 'aria-label': '판서' });
  const side = isT ? h('aside', { class: 'side', 'aria-label': '좌석표' }) : null;
  const bar = h('div', { class: 'lesson-bar' });
  const sbar = isT ? null : h('div', { class: 'student-bar' });
  const overlay = h('div', { class: 'overlay', hidden: true }, h('div', { class: 'center' }, h('p', { class: 'big-note' }, '선생님을 봐 주세요'), h('p', { class: 'muted' }, '잠시 화면이 멈춰요.')));

  const ctx = {
    role, rid: room.rid, lid, no, sid, api,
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
    bar.append(h('strong', {}, room.name), status, h('span', { style: 'flex:1' }),
      toggle('모두 주목', 'attention'), toggle('판서 잠금', 'locks', 'draw'), mode, close);
  } else {
    const leave = h('button', { class: 'btn-plain', type: 'button' }, '나가기');
    leave.addEventListener('click', () => { if (window.confirm('나갈까요? 다시 들어오려면 코드를 넣어야 해요.')) { cleanup(); onExit?.(); } });
    bar.append(h('strong', {}, `${no}번`), status, h('span', { style: 'flex:1' }), leave);
    sbar.append(h('p', { class: 'muted', style: 'margin:0' }, '손들기와 채팅은 다음 단계에서 열려요.'));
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
    parts.push(await plug(board, './draw.js', ctx, '판서'));
    if (isT) parts.push(await plug(side, './seats.js', ctx, '좌석표'));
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
