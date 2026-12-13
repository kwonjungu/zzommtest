// 수업 진행 막대(선생님): 문서 넣기, 수업 순서, 이전과 다음, 질문 띄우기. docs/MVP.md, MVP-CONTRACT.md
// 수업 화면(lesson.js, D 줄 몫)의 위 막대 아래에 진행 막대를 하나 더 붙인다. 수업 문서(step, stepVer)는 듣고, 수업 순서(교사만)는 서버에서 받는다.

import { h, toast, errText, focusView } from './ui.js';
import * as api from './api.js';
import { mountTeacherQuestion } from './teacher-question.js';

export function mountRunBar({ lid }) {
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
  const big = h('button', { class: 'btn-plain', type: 'button', 'aria-pressed': 'false' }, '크게 보기');
  const bar = h('div', { class: 'run-bar', role: 'toolbar', 'aria-label': '수업 진행' }, prev, where, next, h('span', { class: 'spacer' }), upload, order, ask, big);
  const panel = h('section', { class: 'run-panel', hidden: true, 'aria-label': '수업 준비' });
  const head = host.querySelector('.lesson-bar');
  const qbox = h('section', { class: 'run-panel run-question', hidden: true, 'aria-label': '지금 질문' });
  // 문서 탭: 올린 문서를 이름으로 왔다 갔다 한다. 지금 문서를 한 번 더 누르면 쪽 목록이 열린다
  const tabs = h('div', { class: 'doc-tabs', hidden: true, role: 'toolbar', 'aria-label': '문서' });
  const strip = h('div', { class: 'doc-strip', hidden: true, role: 'toolbar', 'aria-label': '쪽 바로 가기' });
  if (head) head.after(bar, tabs, strip, qbox, panel); else host.prepend(bar, tabs, strip, qbox, panel);

  const question = mountTeacherQuestion(qbox, { lid, api });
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
  // 크게 보기: TV 에 띄울 때 좌석표(별명)와 위 막대를 숨기고 자료를 키운다
  const setBig = on => { document.body.classList.toggle('big-view', on); big.setAttribute('aria-pressed', String(on)); big.textContent = on ? '원래대로' : '크게 보기'; };
  big.addEventListener('click', async () => {
    const on = !document.body.classList.contains('big-view');
    setBig(on);
    try { if (on) await document.documentElement.requestFullscreen?.(); else if (document.fullscreenElement) await document.exitFullscreen(); } catch { /* 전체 화면을 못 써도 크게는 보인다 */ }
  });
  const onFull = () => { if (!document.fullscreenElement) setBig(false); };
  document.addEventListener('fullscreenchange', onFull);
  // 화살표와 PageUp, PageDown(발표 리모컨)으로 넘기기. 글을 적는 중이거나 창이 열려 있으면 건드리지 않는다
  const onKey = e => {
    if (e.defaultPrevented || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    if (e.target.closest?.('input, textarea, select, [contenteditable], dialog') || document.querySelector('dialog[open]')) return;
    const d = { ArrowRight: 1, PageDown: 1, ArrowLeft: -1, PageUp: -1 }[e.key];
    if (!d) return;
    e.preventDefault();
    if (!(d > 0 ? next : prev).disabled) go(d);
  };
  document.addEventListener('keydown', onKey);

  (async () => {
    try { offs.push(await api.watchDoc(`class_lessons/${lid}`, l => { lesson = l; refresh(); question.update(l); }, () => {})); } catch { /* 수업 화면이 따로 알린다 */ }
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

  // 올리거나 가져온 문서를 순서 끝에 넣는다. 첫 문서면 바로 첫 쪽을 띄운다(교사가 누를 일을 줄인다, 설계서 1-3)
  async function addDoc(asset) {
    try {
      names.set(asset.assetId, asset.name);
      const before = plan.items.length;
      const p = await editPlan({ op: 'add_pages', assetId: asset.assetId, pages: Array.from({ length: asset.pages }, (_, i) => i + 1) });
      if (!asset.left) closePanel();   // 고른 파일이 더 있으면 이어서 올린다
      if (!lesson?.step && p.items[before]) await api.step(lid, p.items[before].id, lesson?.stepVer || 0);
      toast(docs().size > 1 ? '문서를 넣었어요. 위의 문서 이름을 누르면 바로 넘어가요.' : '문서를 넣었어요. 「다음」으로 넘기세요.');
    } catch (e) { toast(errText(e)); }
  }
  // 지난 수업 문서 가져오기(30일 안, 내 모든 반)
  async function fillLibrary(box) {
    let list = [];
    try { list = (await api.library(lid)).docs || []; } catch { return; }   // 못 받아도 새로 올리기는 된다
    if (!list.length || !box.isConnected) return;
    box.replaceChildren(h('h3', {}, '지난 수업에서 가져오기'), h('div', { class: 'lib-list' }, list.map(d => {
      const b = h('button', { class: 'doc-tab', type: 'button' }, h('span', { class: 'doc-name' }, d.name), h('span', { class: 'doc-count' }, `${d.pages}쪽, ${d.room}`));
      b.addEventListener('click', async () => {
        box.querySelectorAll('button').forEach(x => { x.disabled = true; });
        toast('문서를 가져오는 중이에요.');
        try { await addDoc({ ...(await api.copyAsset(lid, d.lid, d.assetId)), left: 0 }); }
        catch (e) { toast(errText(e)); box.querySelectorAll('button').forEach(x => { x.disabled = false; }); }
      });
      return b;
    })));
  }

  // ---- 자료 올리기(A 줄의 material-upload.js) ----
  async function openUploadPanel() {
    const slot = h('div', { class: 'stack' }, h('p', { class: 'muted' }, '불러오는 중…'));
    const lib = h('div', { class: 'lib' });
    openPanel('upload', '문서 넣기',
      h('p', { class: 'small muted' }, 'PDF, 사진, PPT, 한/글 파일을 고르면 선생님 컴퓨터에서 쪽 그림으로 바꿔 올려요. 원본 파일은 올리지 않아요. 학생 이름이나 얼굴이 보이는 쪽은 빼거나 가려 주세요.'),
      slot, lib);
    fillLibrary(lib);
    let mod = null;
    try { mod = await import('./material-upload.js'); } catch { /* 아직 없음 */ }
    const mount = mod && mod.mountMaterialUpload;
    if (typeof mount !== 'function') { slot.replaceChildren(h('p', { class: 'muted' }, '자료 올리기는 아직 준비 중이에요.')); return; }
    slot.replaceChildren();
    try {
      closeUpload = mount(slot, {
        lid, api,
        onDone: addDoc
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

  // ---- 질문 넣기: 양식은 teacher-question.js, 순서에 넣고 띄우는 일은 여기 ----
  function questionForm(afterId, { now = false } = {}) {
    const slot = h('div');
    openPanel('question', now ? '지금 질문하기' : '질문 끼워 넣기', slot);
    question.form(slot, { now, onMade: async ({ qid, text }) => {
      qtext.set(qid, text);
      const ai = plan.items.findIndex(x => x.id === afterId);
      const p = await editPlan({ op: 'add_question', qid, ...(ai >= 0 ? { at: ai + 1 } : {}) });
      if (!now) { toast('질문을 넣었어요.'); openPlanPanel(); return; }
      closePanel();
      await api.step(lid, p.items.find(x => x.qid === qid).id, lesson?.stepVer || 0);
    } });
  }
  function openQuickQuestion() { questionForm(lesson?.step?.id || (plan.items.at(-1)?.id ?? ''), { now: true }); }

  return {
    destroy() {
      document.removeEventListener('keydown', onKey); document.removeEventListener('fullscreenchange', onFull); setBig(false);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      question.destroy(); try { closeUpload?.(); } catch { /* 이미 정리됨 */ }
      for (const off of offs) try { off?.(); } catch { /* 무시 */ }
      for (const u of thumbs.values()) try { URL.revokeObjectURL(u); } catch { /* 무시 */ }
      bar.remove(); tabs.remove(); strip.remove(); qbox.remove(); panel.remove();
    }
  };
}
