// 선생님 수업 진행: 과목 탭(위), 수업 내용 목록(왼쪽), 이전과 다음(자료 아래), 질문(오른쪽 좌석표 위). 틀은 lesson.js 가 만든다.
// - 과목 탭을 누르면 선생님만 그 과목을 본다. 학생 화면은 「띄우기」를 눌러야 바뀐다(아스트라 D-D2-2).
// - 수업 내용(문서, 질문, 빈 칠판)은 언제든 더한다. 이전과 다음은 학생이 보는 과목 안에서만 움직인다.
// - 수업 문서(step, stepVer)는 듣고, 순서(plan, 교사만)는 서버에서 받는다. 데이터 모양은 lib/plan.js.
// - 준비 모드(prep: true, 사용자 결정 U-D3-2): 수업을 열기 전 반의 다음 수업 준비함을 같은 화면으로 채운다. lid 자리에 api.prepKey(rid).
//   학생에게 띄우기, 이전과 다음, 지금 질문, 퀴즈, TV 화면은 없고, 카드를 누르면 가운데에 미리 보기만 한다. 틀은 teacher.js 의 prepView.
import { h, icon, toast, errText } from './ui.js';
import * as api from './api.js';
import { mountTeacherQuestion } from './teacher-question.js';

const SUBJECTS = ['국어', '수학', '사회', '과학', '영어', '음악', '미술', '체육', '창체'];

export function mountRunBar({ lid, room = {}, prep = false }) {
  const host = document.querySelector('.lesson');
  const find = c => host?.querySelector(c);
  if (!host || !find('.contents')) return { destroy() {} };
  let lesson = null, plan = { items: [], tabs: [{ id: 't0', name: '수업' }], ver: 0 }, view = '', picked = '', busy = false, dead = false;
  const offs = [], names = new Map(), qtext = new Map(), gone = new AbortController();

  // ---- 자리 ----
  const tabsEl = h('div', { class: 'subject-tabs', role: 'tablist', 'aria-label': '과목' });
  find('.tabs-slot').replaceChildren(tabsEl);
  const notice = h('div', { class: 'live-note', hidden: true });
  const list = h('ol', { class: 'content-list' });
  const addBtn = h('button', { class: 'btn-primary add-content', type: 'button' }, '+ 내용 추가');
  // 지금 학생에게 띄운 퀴즈(수업 문서 quiz). 다시 열기와 끝내기
  const quizNote = h('div', { class: 'live-note quiz-note', hidden: true });
  // 서버에서 켠 기능(CLASS_FEATURES). 꺼져 있으면 퀴즈와 게임 메뉴를 숨긴다(docs/MVP.md, 감사2 E M1)
  let features = new Set();
  fetch('/api/config').then(r => r.json()).then(c => { features = new Set(c.features || []); }).catch(() => {});
  find('.contents').replaceChildren(addBtn, quizNote, notice, list);
  const prev = h('button', { class: 'btn-plain run-btn', type: 'button', disabled: true }, '이전');
  const where = h('span', { class: 'run-where', 'aria-live': 'polite' });
  const next = h('button', { class: 'btn-primary run-btn', type: 'button', disabled: true }, '다음');
  const ask = h('button', { class: 'btn-plain', type: 'button' }, '지금 질문');
  const showList = h('button', { class: 'btn-plain only-narrow', type: 'button', 'aria-pressed': 'false' }, '내용');
  const nav = h('div', { class: 'run-bar', role: 'toolbar', 'aria-label': '수업 진행' }, showList, h('span', { class: 'spacer' }), prev, where, next, h('span', { class: 'spacer' }), ask);
  const qbox = h('section', { class: 'run-question', hidden: true, 'aria-label': '지금 질문' });
  const big = h('button', { class: 'btn-plain', type: 'button' }, 'TV 화면으로 크게');
  const small = h('button', { class: 'btn-plain big-exit', type: 'button' }, '원래대로');
  // 준비 모드: 가운데는 고른 내용의 미리 보기(학생 화면과 상관없음)
  const preview = h('div', { class: 'prep-preview', 'aria-live': 'polite' });
  if (prep) find('.lesson-center').append(preview);
  else {
    find('.lesson-center').append(nav);
    find('.side').prepend(qbox);
    find('.more-slot')?.append(big); nav.append(small);
  }
  const question = mountTeacherQuestion(qbox, { lid, api, onPlan: (p, qid, text) => { qtext.set(qid, text); setPlan(p); } });

  // ---- 계산 ----
  const at = id => plan.items.findIndex(x => x.id === id);
  const now = () => plan.items[at(lesson?.step?.id)] || null;
  const inTab = t => plan.items.filter(x => x.tab === t);
  const liveTab = () => now()?.tab || '';
  const tabName = id => plan.tabs.find(x => x.id === id)?.name || '';
  const title = it => it.kind === 'question' ? (qtext.get(it.qid) || '질문') : it.assetId ? (names.get(it.assetId) || '문서').replace(/\.(pdf|pptx|hwpx?|png|jpe?g|webp)$/i, '') : (it.name || '빈 칠판');
  // 카드 묶음: 이어진 같은 문서의 쪽을 한 장으로. 질문이 사이에 끼면 두 장이 된다(실제 차례 그대로)
  function cards(t) {
    const out = [];
    for (const it of inTab(t)) {
      const c = out.at(-1);
      if (c && it.assetId && c.items[0].assetId === it.assetId) c.items.push(it); else out.push({ key: it.id, items: [it] });
    }
    return out;
  }
  // 과목마다, 문서마다 마지막으로 보던 곳(새로 고쳐도 남게 이 기기에)
  const KEY = `class_last:${lid}`;
  let last = {};
  try { last = JSON.parse(sessionStorage.getItem(KEY) || '{}') || {}; } catch { /* 처음부터 */ }
  const lastIn = c => c.items.find(x => x.id === last[c.items[0].assetId + c.items[0].tab]) || c.items[0];

  // ---- 서버 ----
  function setPlan(p) {
    if (dead || !p || !Array.isArray(p.items)) return;
    plan = { ...p, tabs: p.tabs?.length ? p.tabs : plan.tabs };
    if (!plan.tabs.some(x => x.id === view)) view = liveTab() || plan.tabs[0].id;
    draw();
  }
  async function loadPlan() {
    try {
      const [p, d] = await Promise.all([api.planGet(lid), api.drafts(lid)]);
      for (const x of d.drafts || []) qtext.set(x.qid, x.question);
      for (const a of p.assets || []) names.set(a.id, a.name);
      setPlan(p.plan);
    } catch (e) { toast(errText(e)); }
  }
  // 다른 창에서 먼저 바꿨으면(409) 최신 순서를 받아 한 번 더. 자리는 숫자가 아니라 after(항목 id)로 보내 서버가 다시 센다
  async function edit(op) {
    for (let k = 0; ; k++) {
      try { const r = await api.planEdit(lid, { ...op, baseVer: plan.ver || 0 }); setPlan(r.plan); return r; }
      catch (e) { if (e.code !== 'stale_plan' || k) throw e; await loadPlan(); }
    }
  }
  const tryEdit = async op => { try { return await edit(op); } catch (e) { toast(errText(e)); return null; } };
  async function show(id) {   // 학생에게 띄우기(준비 모드는 미리 보기)
    if (prep) { if (at(id) >= 0) { picked = id; draw(); } return; }
    if (busy || !id || id === lesson?.step?.id) return;
    busy = true; drawNav();
    try { const r = await api.step(lid, id, lesson?.stepVer || 0); if (lesson && r.stepVer > (lesson.stepVer || 0)) lesson = { ...lesson, step: r.step, stepVer: r.stepVer }; picked = ''; view = plan.items[at(id)]?.tab || view; }
    catch (e) { toast(e.code === 'stale_step' ? '화면이 바뀌었어요. 한 번 더 눌러 주세요.' : errText(e)); }
    finally { busy = false; draw(); }
  }
  const go = d => {
    const cur = now(), seq = inTab(cur ? cur.tab : view);
    show(cur ? seq[seq.indexOf(cur) + d]?.id : seq[0]?.id);
  };

  // ---- 그리기 ----
  let drawn = '';
  function draw() {
    const cur = now();
    if (cur) {
      const k = cur.assetId + cur.tab;
      if (cur.assetId && last[k] !== cur.id) { last[k] = cur.id; }
      last['tab' + cur.tab] = cur.id;
      try { sessionStorage.setItem(KEY, JSON.stringify(last)); } catch { /* 무시 */ }
    }
    drawNav();
    const key = JSON.stringify([plan, view, picked, cur?.id, [...names], [...qtext]]);
    if (key === drawn) return;   // 같은 모양이면 그대로(누르는 중 초점이 사라지지 않게)
    drawn = key;
    drawTabs(); drawList(); drawPreview();
  }
  // 준비 모드 가운데: 고른 쪽 그림, 질문 글, 빈 칠판
  let previewKey = null, previewUrl = '';
  async function drawPreview() {
    if (!prep) return;
    const it = plan.items[at(picked)] || null, k = it ? it.id : '';
    if (k === previewKey) return;
    previewKey = k;
    if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = ''; }
    if (!it) return preview.replaceChildren(h('p', { class: 'muted' }, plan.items.length ? '왼쪽에서 내용을 누르면 여기에 보여요.' : '수업에 쓸 문서와 질문을 미리 담아 두세요. 수업을 열면 그대로 들어와요.'));
    if (it.kind === 'question') return preview.replaceChildren(h('div', { class: 'prep-q' }, icon('question'), h('p', {}, qtext.get(it.qid) || '질문')));
    if (!it.assetId) return preview.replaceChildren(h('div', { class: 'prep-q' }, icon('board'), h('p', {}, it.name || '빈 칠판')));
    preview.replaceChildren(h('p', { class: 'muted' }, '불러오는 중…'));
    try {
      const url = await api.pageImage(lid, it.pageNo);
      if (previewKey !== k || dead) return URL.revokeObjectURL(url);
      previewUrl = url;
      preview.replaceChildren(h('img', { src: url, alt: title(it) }));
    } catch (e) { if (previewKey === k) preview.replaceChildren(h('p', { class: 'muted' }, errText(e))); }
  }
  function drawNav() {
    const cur = now(), seq = cur ? inTab(cur.tab) : inTab(view), i = seq.indexOf(cur);
    prev.disabled = busy || i < 1;
    next.disabled = busy || !seq.length || i === seq.length - 1;
    const to = seq[i + 1];
    next.textContent = !cur && seq.length ? '수업 시작' : to?.kind === 'question' ? '다음 질문' : '다음';
    if (!cur) { where.textContent = ''; return; }
    const pages = cur.assetId ? seq.filter(x => x.assetId === cur.assetId) : [];
    where.textContent = pages.length ? `${pages.indexOf(cur) + 1} / ${pages.length}쪽` : title(cur);
  }
  function drawTabs() {
    const live = liveTab();
    tabsEl.replaceChildren(...plan.tabs.map(t => h('button', { class: 'subject-tab', type: 'button', role: 'tab', 'aria-selected': String(t.id === view),
      onclick: () => { if (t.id === view) return tabMenu(t); view = t.id; picked = ''; draw(); } },
      h('span', {}, t.name), t.id === live ? h('span', { class: 'on-air' }, '띄움') : '')),
      h('button', { class: 'subject-tab subject-add', type: 'button', 'aria-label': '과목 추가', title: '과목 추가', onclick: () => tabForm() }, '+'));
    tabsEl.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }
  const seen = new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) { seen.unobserve(e.target); loadThumb(Number(e.target.dataset.page), e.target); } }, { rootMargin: '200px' });
  function pic(it, label) {
    const el = h('span', { class: 'thumb', 'aria-hidden': 'true' }, it.kind === 'question' ? icon('question') : it.assetId ? label || '' : icon('board'));
    if (it.assetId) { el.dataset.page = it.pageNo; if (thumbs.has(it.pageNo)) loadThumb(it.pageNo, el); else seen.observe(el); }
    return el;
  }
  const thumbs = new Map();   // pageNo → 미리보기 주소(blob). 보이는 것만 받는다
  async function loadThumb(pageNo, el) {
    try {
      if (!thumbs.has(pageNo)) thumbs.set(pageNo, api.pageImage(lid, pageNo, { thumb: true }));
      el.replaceChildren(h('img', { src: await thumbs.get(pageNo), alt: '' }));
    } catch { thumbs.delete(pageNo); }
  }
  function drawList() {
    const cur = now(), live = liveTab(), away = !!cur && view !== live, cs = cards(view);
    notice.hidden = !away;
    if (away) {
      const target = picked || last['tab' + view] || inTab(view)[0]?.id;
      notice.replaceChildren(h('p', {}, `학생은 지금 「${tabName(live)}」을(를) 봐요.`),
        at(target) >= 0 ? h('button', { class: 'btn-primary', type: 'button', onclick: () => show(target) }, '학생에게 띄우기') : '');
    }
    if (!cs.length) {
      list.replaceChildren(h('li', { class: 'content-empty' }, h('img', { src: '/assets/theme/jjumi-empty.svg', alt: '' }), h('p', {}, '문서나 질문을 추가해요.')));
      return;
    }
    list.replaceChildren(...cs.map((c, i) => {
      const one = c.items[0], on = !!cur && c.items.includes(cur), sel = c.items.some(x => x.id === picked), many = c.items.length > 1;
      const pages = one.assetId ? inTab(view).filter(x => x.assetId === one.assetId) : [];
      const sub = !one.assetId ? '' : c.items.length === pages.length ? `${pages.length}쪽` : many ? `${pages.indexOf(one) + 1}~${pages.indexOf(c.items.at(-1)) + 1}쪽` : `${pages.indexOf(one) + 1}쪽`;
      const choose = id => { if (away) { picked = id; draw(); } else show(id); };
      return h('li', { class: 'content-card' + (on ? ' is-on' : '') + (sel ? ' is-picked' : '') },
        h('div', { class: 'content-head' },
          h('button', { class: 'content-main', type: 'button', ...(on ? { 'aria-current': 'true' } : {}), onclick: () => { if (!on) choose(lastIn(c).id); } },
            pic(one), h('span', { class: 'content-text' }, h('span', { class: 'content-title' }, title(one)), sub ? h('span', { class: 'content-sub' }, sub) : '')),
          h('button', { class: 'content-more', type: 'button', 'aria-label': `${title(one)} 더 보기`, onclick: () => cardMenu(cs, i) }, icon('more'))),
        many && (on || sel) ? h('div', { class: 'content-pages' }, c.items.map(x => h('button', { class: 'content-page', type: 'button', 'aria-label': `${pages.indexOf(x) + 1}쪽`, ...(x === cur || x.id === picked ? { 'aria-current': 'true' } : {}), onclick: () => choose(x.id) },
          pic(x, String(pages.indexOf(x) + 1)), h('span', {}, String(pages.indexOf(x) + 1))))) : '');
    }));
    list.querySelector('.content-page[aria-current], .is-on')?.scrollIntoView?.({ block: 'nearest' });
  }

  // ---- 창(한 번에 하나) ----
  let closeUpload = null;
  const sheet = h('dialog', { class: 'sheet' });
  host.append(sheet);
  // close 사건은 조금 늦게 온다. 그사이 새 창을 열었으면(sheet.open) 새 내용을 지우지 않는다
  const tidy = () => { try { closeUpload?.(); } catch { /* 이미 정리됨 */ } closeUpload = null; sheet.replaceChildren(); };
  sheet.addEventListener('close', () => { if (!sheet.open) tidy(); });
  const closeSheet = () => { if (sheet.open) { sheet.close(); tidy(); } };
  function openSheet(name, ...kids) {
    closeSheet();
    sheet.replaceChildren(h('div', { class: 'sheet-head' }, h('h2', {}, name), h('button', { class: 'btn-plain', type: 'button', onclick: closeSheet }, '닫기')), ...kids);
    sheet.className = 'sheet';
    sheet.showModal();
  }
  const row = (label, fn, { cls = 'btn-plain', ic = '', off = false } = {}) => h('button', { class: 'menu-row ' + cls, type: 'button', disabled: off, onclick: () => { closeSheet(); fn(); } }, ic ? icon(ic) : '', label);

  function addMenu() {
    openSheet(`「${tabName(view)}」에 추가`, h('div', { class: 'add-grid' },
      row('문서와 그림', openUpload, { ic: 'doc' }), row('질문', () => questionForm({ now: false }), { ic: 'question' }),
      !prep && features.has('quiz') ? row('퀴즈', openQuiz, { ic: 'question' }) : '',
      !prep && features.has('quiz') ? row('퀴즈 게임', openGame, { ic: 'grid' }) : '',
      row('빈 칠판', async () => { const r = await tryEdit({ op: 'add_board', tab: view }); if (r && !lesson?.step) show(r.id); }, { ic: 'board' })));
  }
  function cardMenu(cs, i) {
    const c = cs[i], ids = c.items.map(x => x.id), on = ids.includes(lesson?.step?.id);
    const order = to => { const a = cs.slice(); a.splice(i, 1); a.splice(to, 0, c); return tryEdit({ op: 'order', tab: view, ids: a.flatMap(x => x.items.map(y => y.id)) }); };
    openSheet(title(c.items[0]),
      h('div', { class: 'menu' },
        on || prep ? '' : row('학생에게 띄우기', () => show(lastIn(c).id), { cls: 'btn-primary' }),
        row('이 뒤에 질문 넣기', () => questionForm({ after: on ? lesson.step.id : ids.at(-1) })),
        row('위로', () => order(i - 1), { off: i === 0 }), row('아래로', () => order(i + 1), { off: i === cs.length - 1 }),
        row('빼기', () => { if (window.confirm(`「${title(c.items[0])}」을(를) 뺄까요?`)) tryEdit({ op: 'remove_items', ids }); }, { cls: 'btn-warn', off: on })),
      on ? h('p', { class: 'muted small' }, '학생이 보고 있어서 지금은 뺄 수 없어요.') : '');
  }
  function tabForm(t) {
    const inp = h('input', { type: 'text', maxlength: '12', value: t?.name || '', 'aria-label': '과목 이름', placeholder: '예: 아침 활동' });
    const save = async name => {
      if (!name.trim()) return inp.focus();
      closeSheet();
      const r = await tryEdit(t ? { op: 'rename_tab', id: t.id, name } : { op: 'add_tab', name });
      if (r?.id) { view = r.id; draw(); }
    };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') save(inp.value); });
    openSheet(t ? '과목 이름 바꾸기' : '과목 추가', h('div', { class: 'chips' }, SUBJECTS.map(n => h('button', { class: 'btn-plain', type: 'button', onclick: () => save(n) }, n))),
      h('div', { class: 'row' }, inp, h('button', { class: 'btn-primary', type: 'button', onclick: () => save(inp.value) }, t ? '바꾸기' : '추가')));
  }
  function tabMenu(t) {
    openSheet(t.name, h('div', { class: 'menu' }, row('이름 바꾸기', () => tabForm(t)),
      row('과목 닫기', () => { const n = inTab(t.id).length; if (!n || window.confirm(`「${t.name}」에 담긴 내용도 함께 빠져요. 닫을까요?`)) tryEdit({ op: 'remove_tab', id: t.id }); }, { cls: 'btn-warn', off: plan.tabs.length < 2 || liveTab() === t.id })),
      liveTab() === t.id ? h('p', { class: 'muted small' }, '학생이 보고 있는 과목은 닫을 수 없어요.') : '');
  }

  // ---- 문서 ----
  async function openUpload() {
    const tab = view, slot = h('div', { class: 'stack' }), lib = h('div', { class: 'lib' });
    openSheet('문서와 그림', slot, lib);
    sheet.classList.add('sheet--wide');
    const add = doc => addDoc(doc, tab);
    fillLibrary(lib, add);
    try { const { mountMaterialUpload } = await import('./material-upload.js'); if (slot.isConnected) closeUpload = mountMaterialUpload(slot, { lid, api, onDone: add }); }
    catch (e) { slot.replaceChildren(h('p', { class: 'muted' }, errText(e))); }
  }
  // 올리거나 가져온 문서를 과목 끝에 넣는다. 수업에 아직 아무것도 안 띄웠으면 첫 쪽을 바로 띄운다
  async function addDoc(asset, tab) {
    try {
      names.set(asset.assetId, asset.name);
      const { plan: p } = await edit({ op: 'add_pages', assetId: asset.assetId, pages: Array.from({ length: asset.pages }, (_, i) => i + 1), tab });
      if (!asset.left) closeSheet();
      if (!lesson?.step) await show(p.items.find(x => x.assetId === asset.assetId)?.id);
      if (prep || lesson?.step) toast(prep ? '준비함에 넣었어요.' : '수업 내용에 넣었어요.');
    } catch (e) { toast(errText(e)); }
  }
  async function fillLibrary(box, add) {   // 지난 수업 문서(30일 안, 내 모든 반)
    let docs = [];
    try { docs = (await api.library(lid)).docs || []; } catch { return; }
    if (!docs.length || !box.isConnected) return;
    const lock = on => box.querySelectorAll('button').forEach(b => { b.disabled = on; });
    box.replaceChildren(h('h3', {}, '지난 수업에서 가져오기'), h('div', { class: 'chips' }, docs.map(d => h('button', { class: 'btn-plain lib-doc', type: 'button', title: `${d.name} (${d.room})`, onclick: async () => {
      lock(true); toast('가져오는 중이에요.');
      try { await add({ ...(await api.copyAsset(lid, d.lid, d.assetId)), left: 0 }); } catch (e) { toast(errText(e)); lock(false); }
    } }, `${d.name} (${d.pages}쪽)`))));
  }

  // ---- 퀴즈(코스웨어: 만들기, 내주기, 결과). 회차를 내면 학생 화면이 퀴즈로 바뀐다 ----
  async function openQuiz() {
    const slot = h('div');
    openSheet('퀴즈', slot);
    sheet.classList.add('sheet--wide');
    try {
      const { mountCourseware } = await import('./quiz-course.js');
      if (!slot.isConnected) return;
      const cw = mountCourseware(slot, { rid: room.rid || lesson?.rid, room, api, lid, onPlay: async run => {
        if (run.mode !== 'live' && run.mode !== 'self') return;   // 낱말 카드는 선생님 화면에서만
        try { await api.lessonState(lid, { quiz: { qid: run.qid, runId: run.runId, mode: run.mode } }); } catch (e) { toast(errText(e)); }
      } });
      closeUpload = () => cw?.destroy?.();
    } catch (e) { slot.replaceChildren(h('p', { class: 'muted' }, errText(e))); }
  }
  function drawQuiz() {
    const q = lesson?.quiz;
    quizNote.hidden = !q;
    if (!q) return quizNote.replaceChildren();
    quizNote.replaceChildren(h('p', {}, q.mode === 'live' ? '학생 화면에 다 같이 푸는 퀴즈가 떠 있어요.' : '학생이 각자 퀴즈를 풀고 있어요.'),
      h('div', { class: 'row' }, h('button', { class: 'btn-plain', type: 'button', onclick: openQuiz }, '퀴즈 화면'),
        h('button', { class: 'btn-primary', type: 'button', onclick: async () => { try { await api.lessonState(lid, { quiz: null }); } catch (e) { toast(errText(e)); } } }, '퀴즈 끝내기')));
  }

  // ---- 퀴즈 게임: 만들어 둔 퀴즈를 골라 반 전체가 실시간 게임으로. 학생 화면은 판 문서를 듣고 저절로 바뀐다 ----
  async function openGame() {
    const slot = h('div', { class: 'stack' }, h('p', { class: 'muted' }, '불러오는 중이에요.'));
    openSheet('퀴즈 게임', slot);
    sheet.classList.add('sheet--full');   // 교실 TV 에 띄우는 화면이라 가득 채운다
    let host = null;
    const start = async (items, title) => {
      const { mountGameHost } = await import('./game-host.js');
      if (!slot.isConnected) return;
      slot.replaceChildren();
      host = mountGameHost(slot, { lid, api, items, title, onEnd: () => closeSheet() });
      closeUpload = () => host?.destroy?.();
    };
    try {
      const rid = room.rid || lesson?.rid;
      const g = await new Promise(res => { let off; api.watchDoc(`class_lessons/${lid}/quiz/game`, d => { res(d); try { off?.(); } catch { /* 무시 */ } }, () => res(null)).then(f => { off = f; }); });
      if (g && g.status && g.status !== 'end') return start(null, '');   // 열려 있는 판으로 돌아간다
      const qs = await new Promise(res => { let off; api.watchQuery(`class_rooms/${rid}/quizzes`, {}, d => { res(d); try { off?.(); } catch { /* 무시 */ } }, () => res([])).then(f => { off = f; }); });
      const { toGameItems } = await import('./quiz-cards.js');
      const ok = qs.map(q => ({ q, items: toGameItems(q) })).filter(x => x.items.length >= 3);
      if (!slot.isConnected) return;
      slot.replaceChildren(ok.length
        ? h('div', { class: 'stack' }, h('p', {}, '게임으로 풀 퀴즈를 골라요.'), h('div', { class: 'chips' }, ok.map(({ q, items }) => h('button', { class: 'btn-plain lib-doc', type: 'button', onclick: () => start(items, q.title || '퀴즈') }, `${q.title || '퀴즈'} (${items.length}문제)`))))
        : h('div', { class: 'stack' }, h('p', {}, '보기가 있는 문제가 3개 넘는 퀴즈가 있어야 게임을 할 수 있어요.'), h('button', { class: 'btn-primary', type: 'button', onclick: () => openQuiz() }, '퀴즈 만들러 가기')));
    } catch (e) { slot.replaceChildren(h('p', { class: 'muted' }, errText(e))); }
  }

  // ---- 질문 ----
  function questionForm({ now: live = false, after = '' } = {}) {
    const slot = h('div'), tab = live ? liveTab() || view : view;
    openSheet(live ? '지금 질문' : '질문 추가', slot);
    sheet.classList.add('sheet--mid');
    question.form(slot, { now: live, onMade: async ({ qid, text }) => {
      qtext.set(qid, text);
      const { plan: p } = await edit({ op: 'add_question', qid, tab, ...(after ? { after } : {}) });
      closeSheet();
      if (live) await show(p.items.find(x => x.qid === qid)?.id); else toast(prep ? '준비함에 넣었어요.' : '수업 내용에 넣었어요.');
      if (prep) show(p.items.find(x => x.qid === qid)?.id);
    } });
  }

  // ---- 누르기 ----
  const on = (el, type, fn) => el.addEventListener(type, fn, { signal: gone.signal });
  on(addBtn, 'click', addMenu);
  // 크게 보기: TV 에는 자료만. 좌석표(별명)와 목록은 숨긴다
  const setBig = v => document.body.classList.toggle('big-view', v);
  if (!prep) bindRun();
  function bindRun() {   // 수업 진행 단추(준비 모드에는 없음)
    on(prev, 'click', () => go(-1)); on(next, 'click', () => go(1));
    on(ask, 'click', () => questionForm({ now: true, after: lesson?.step?.id || '' }));
    on(showList, 'click', () => { const v = host.classList.toggle('show-contents'); showList.setAttribute('aria-pressed', String(v)); });
    on(big, 'click', async () => { setBig(true); try { await document.documentElement.requestFullscreen?.(); } catch { /* 전체 화면이 안 되어도 크게는 보인다 */ } });
    on(small, 'click', () => { setBig(false); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); });
    on(document, 'fullscreenchange', () => { if (!document.fullscreenElement) setBig(false); });
    // 화살표와 PageUp, PageDown(발표 리모컨). 글을 적는 중이거나 창이 열려 있으면 건드리지 않는다
    on(document, 'keydown', e => {
      if (e.defaultPrevented || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      if (e.target.closest?.('input, textarea, select, [contenteditable], dialog') || document.querySelector('dialog[open]')) return;
      const d = { ArrowRight: 1, PageDown: 1, ArrowLeft: -1, PageUp: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      if (!(d > 0 ? next : prev).disabled) go(d);
    });
  }

  (async () => {
    if (prep) { await loadPlan(); return draw(); }   // 준비함: 수업 문서가 없다
    try {
      const off = await api.watchDoc(`class_lessons/${lid}`, l => {
        if (!l || dead) return;
        const before = liveTab();
        lesson = l;
        if (liveTab() && liveTab() !== before && (!view || view === before)) view = liveTab();   // 다른 창에서 과목을 바꾼 경우에도 따라간다
        draw(); drawQuiz(); question.update(l);
      }, () => {});
      if (dead) off?.(); else offs.push(off);
    } catch { /* 수업 화면이 따로 알린다 */ }
    await loadPlan();
  })();

  return {
    destroy() {
      if (dead) return;
      dead = true; gone.abort(); seen.disconnect(); question.destroy(); closeSheet(); setBig(false);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      for (const off of offs) try { off?.(); } catch { /* 무시 */ }
      for (const u of thumbs.values()) Promise.resolve(u).then(x => URL.revokeObjectURL(x)).catch(() => {});
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    }
  };
}
