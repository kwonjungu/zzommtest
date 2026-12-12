// 작은 화면 도구: 요소 만들기, 알림, 화면 바꾸기. 외부 라이브러리 없음.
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
export function toast(text, ms = 3500) {
  const t = document.getElementById('toast');
  if (!t) return;
  t.textContent = text; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}
export function show(node, { wide = false, kid = false } = {}) {
  const v = document.getElementById('view');
  v.className = 'view' + (wide ? ' wide' : '') + (kid ? ' kid' : '');
  v.replaceChildren(node);
  window.scrollTo(0, 0);
}
export function topRight(...nodes) { document.getElementById('topbar-right').replaceChildren(...nodes); }
// 한국 시각 "12월 13일 오후 3:05"
export function kstText(ms) {
  try { return new Date(ms).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }
  catch { return new Date(ms).toLocaleString(); }
}
export const errText = e => (e && e.message) || '잠시 뒤 다시 해 주세요.';
