// 작은 화면 도구: 요소 만들기, 알림, 화면 바꾸기. 외부 라이브러리 없음.
// 단추 앞 그림(장식이라 화면 읽기 프로그램에는 안 들린다)
export const icon = n => h('img', { class: 'ic', src: `/assets/theme/ic-${n}.svg`, alt: '', 'aria-hidden': 'true' });
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.setAttribute('style', v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;   // 우리가 만든 SVG 에만 쓴다
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
let toastTimer = null;
// 알림: 글 길이에 맞춰 오래 보여 준다(저학년은 천천히 읽는다). 오류는 화면 읽기 프로그램이 바로 읽게 alert 로.
// 누르거나 Esc 를 누르면 닫힌다.
let toastEl = null;
export function toast(text, ms, { error = false } = {}) {
  const t = toastEl || (toastEl = document.getElementById('toast'));
  if (!t) return;
  const msg = String(text || '');
  const wait = ms ?? Math.min(9000, Math.max(3500, msg.length * 120));
  t.setAttribute('role', error ? 'alert' : 'status');
  t.setAttribute('aria-live', error ? 'assertive' : 'polite');
  t.classList.toggle('toast--error', !!error);
  t.textContent = msg; t.hidden = false;
  // 열린 창(dialog)은 맨 위 층에 떠 있어 바깥 알림을 덮는다(R4-2). 알림도 맨 위 층(popover)에 띄워 창보다 위에 보이게 한다.
  // 창 안으로 옮기면 창이 기준이 되어 폭이 좁아지고 글이 세로로 쌓였다(2026-12-13 안내서 사진에서 발견)
  if (t.showPopover) { if (!t.hasAttribute('popover')) t.setAttribute('popover', 'manual'); try { if (t.matches(':popover-open')) t.hidePopover(); t.showPopover(); } catch { /* 없으면 예전대로 */ } }
  if (!t.dataset.bound) {
    t.dataset.bound = '1';
    t.addEventListener('click', () => { hideToast(t); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !t.hidden) hideToast(t); });
  }
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { hideToast(t); }, wait);
}
function hideToast(t) { t.hidden = true; try { if (t.matches?.(':popover-open')) t.hidePopover(); } catch { /* 무시 */ } }
// 화면 바꾸기: 새 화면의 첫 제목(없으면 화면 자체)으로 초점을 옮겨, 키보드와 화면 읽기 프로그램이 새 화면 처음부터 시작하게 한다.
// focus:false 면 옮기지 않는다(입력 칸에 바로 초점을 줄 화면).
export function show(node, { wide = false, kid = false, focus = true } = {}) {
  const v = document.getElementById('view');
  v.className = 'view' + (wide ? ' wide' : '') + (kid ? ' kid' : '');
  v.replaceChildren(node);
  window.scrollTo(0, 0);
  if (focus) focusView(v);
}
// 새 화면 제목으로 초점 옮기기(따로 불러도 된다): 화면 일부만 바꾼 뒤에도 focusView() 로 제목에 초점을 준다.
export function focusView(root = document.getElementById('view')) {
  if (!root) return;
  const target = root.querySelector('h1, h2') || root;
  if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
  try { target.focus({ preventScroll: true }); } catch { /* 오래된 브라우저 */ }
}
// 입력 칸 오류: 칸 바로 아래에 글로 알리고(색만으로 알리지 않음) 칸에 초점을 준다. clearFieldError 로 지운다.
export function fieldError(input, message) {
  if (!input) return;
  let id = input.getAttribute('aria-describedby');
  let box = id && document.getElementById(id);
  if (!box || !box.classList.contains('field-error')) {
    id = (input.id || 'f' + Math.random().toString(36).slice(2, 8)) + '-err';
    box = h('p', { id, class: 'field-error', role: 'alert' });
    input.insertAdjacentElement('afterend', box);
    input.setAttribute('aria-describedby', id);
  }
  box.textContent = message;
  input.setAttribute('aria-invalid', 'true');
  input.focus();
}
export function clearFieldError(input) {
  if (!input) return;
  const id = input.getAttribute('aria-describedby');
  const box = id && document.getElementById(id);
  if (box && box.classList.contains('field-error')) { box.remove(); input.removeAttribute('aria-describedby'); }
  input.removeAttribute('aria-invalid');
}
export function topRight(...nodes) { document.getElementById('topbar-right').replaceChildren(...nodes); }
// 한국 시각 "12월 13일 오후 3:05"
export function kstText(ms) {
  try { return new Date(ms).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }
  catch { return new Date(ms).toLocaleString(); }
}
// 오류 글: 서버가 준 쉬운 글을 그대로 쓰고, 너무 잦은 요청(429)이면 몇 초 뒤에 다시 하면 되는지 덧붙인다.
export function errText(e) {
  const base = (e && e.message) || '잠시 뒤 다시 해 주세요.';
  const sec = Number(e?.extra?.retryAfter);
  if (e?.status === 429 && Number.isFinite(sec) && sec > 0) return `${base} (${Math.ceil(sec)}초 뒤에 다시 눌러 주세요)`;
  return base;
}
