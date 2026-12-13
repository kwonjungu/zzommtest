// 반 하나의 퀴즈 홈(코스웨어): 만들기, 내주기, 결과 세 단계를 한 화면에서 한다.
//   mountCourseware(el, { rid, room, api, lid?, onPlay? }) → { destroy() }
//   lid 가 있으면(수업 안) 다 같이 풀기까지, 없으면 각자 풀기와 낱말 카드만 낸다.
//   lid 가 없으면 이 화면이 api.teacherEnterRoom(rid) 로 반 자료 읽기 권한을 받는다. 수업 안에서는 꼭 lid 를 넘긴다.
//   onPlay({ qid, runId, mode }) : 회차가 만들어진 순간. 학생 화면을 퀴즈로 바꿀 때 쓴다.
import { h, errText } from './ui.js';
import { theme, countText, focusTo } from './quiz-cards.js';
import { mountQuizMaker, aiReady } from './quiz-make.js';
import { mountQuizHost } from './quiz-host.js';
import { mountQuizResults, gridOf, classRate } from './quiz-results.js';

const PAGE = 30;
const day = ms => { try { return new Date(ms).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric' }); } catch { return ''; } };

// 꾸러미마다 지금 할 일: 'check' 확인, 'give' 내주기, 'open' 진행 중, 'done' 결과 보기
export function stageOf(quiz, run) {
  if ((quiz.items || []).some(i => i.checked !== true)) return 'check';
  return !run ? 'give' : run.status === 'open' ? 'open' : 'done';
}

export function mountCourseware(el, { rid, room, api, lid = '', onPlay }) {
  const root = h('section', { class: 'zq-course' });
  el.replaceChildren(root);
  let dead = false, part = null, offs = [], rowOffs = new Map(), quizzes = null, io = null;
  const runs = new Map(), rates = new Map();   // qid → 마지막 회차(없으면 null), runId → 반 정답률
  const stopRows = () => { io?.disconnect(); io = null; for (const f of rowOffs.values()) f(); rowOffs.clear(); };
  const swap = fn => { part?.destroy(); part = null; stopRows(); home.list = null; root.replaceChildren(); part = fn(root); };

  // ---- 다른 화면으로 ----
  const make = (opt = {}) => swap(box => mountQuizMaker(box, { lid, rid, api, ...opt, onDone: d => give(d.qid), onExit: home }));
  // 다 같이 풀기는 TV 에 떠 있으므로 끝나도 학생별 표를 저절로 열지 않는다(B-M2). 결과는 홈의 '결과 보기'로 연다
  const give = (qid, runId = '') => swap(box => mountQuizHost(box, { lid, rid, qid, runId, api, onRun: onPlay, onEnd: r => { runs.delete(qid); if (r.finished && r.runId && r.mode === 'self') results(qid, r.runId); else home(); } }));
  const results = (qid, runId, live = false) => swap(box => mountQuizResults(box, { rid, qid, runId, api, live, onBack: home, onAgain: d => give(d.qid) }));

  // ---- 홈 ----
  function home() {
    if (dead) return;
    part?.destroy(); part = null; stopRows();
    const t = h('h2', {}, room?.name ? `${room.name} 퀴즈` : '퀴즈'), list = h('ul', { class: 'zq-packs' });
    const auto = bigBtn('자동으로 만들기', '문서나 글을 넣으면 문제가 나와요', PIC.auto, () => make({ start: 'auto' }), 'is-main'), hand = bigBtn('직접 만들기', '한 장씩 적어요', PIC.hand, () => make({ start: 'new' }));
    const setAi = on => { auto.hidden = !on; hand.classList.toggle('is-main', !on); };   // 서버가 AI 기능을 끈 동안은 직접 만들기만
    aiReady(api, rid).then(setAi);
    root.replaceChildren(h('div', { class: 'zq zq-home' }, t,
      h('div', { class: 'zq-start' }, auto, hand),
      h('div', { class: 'zq-steps', 'aria-hidden': 'true' }, ['만들기', '내주기', '결과'].map((s, i) => h('span', {}, h('i', {}, i + 1), s))), list));
    home.list = list; focusTo(t); drawList();
  }
  const bigBtn = (name, sub, pic, fn, cls = '') => h('button', { type: 'button', class: 'zq-bigbtn ' + cls, onclick: fn }, h('span', { 'aria-hidden': 'true', html: pic }), h('span', {}, h('b', {}, name), h('small', {}, sub)));
  function drawList(bad) {
    const list = home.list; if (!list) return;
    if (bad) return list.replaceChildren(h('li', { class: 'zq-empty' }, theme('oops'), h('p', {}, '퀴즈를 불러오지 못했어요. 잠시 뒤 다시 열어 주세요.')));
    if (!quizzes) return list.replaceChildren(h('li', { class: 'zq-hint' }, '불러오는 중…'));
    if (!quizzes.length) return list.replaceChildren(h('li', { class: 'zq-empty' }, theme('empty'), h('p', {}, '첫 퀴즈를 만들어 보세요.')));
    stopRows();
    list.replaceChildren(...quizzes.map(z => { const li = h('li', { class: 'zq-pack', 'data-q': z.id }); fill(li, z); return li; }));
    // 마지막 회차는 화면에 보이는 꾸러미만 읽는다
    io = new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) { io?.unobserve(e.target); follow(e.target); } });
    for (const li of list.children) io.observe(li);
  }
  // 꾸러미 한 줄: 만들기 | 내주기 | 결과. 지금 할 일 하나만 색 단추
  function fill(li, z) {
    const run = runs.get(z.id), st = stageOf(z, run), rate = run && rates.get(run.runId), left = (z.items || []).filter(i => i.checked !== true).length;
    const only = (z.items || []).length > 0 && z.items.every(i => i.type === 'pair');
    // 화면의 채운 단추는 '자동으로 만들기' 하나. 꾸러미의 지금 할 일은 테두리 단추로(D5)
    const b = (text, fn, main) => h('button', { type: 'button', class: (main ? 'btn-ghost' : 'btn-plain') + ' zq-big', onclick: fn }, text);
    li.replaceChildren(
      h('div', { class: 'zq-seg1' }, h('b', { class: 'zq-pack-name' }, z.title), h('div', { class: 'zq-row' }, h('span', { class: 'zq-hint' }, countText(z.items || [])), left > 0 && h('span', { class: 'zq-chip' }, `확인 필요 ${left}`), b(left ? '확인하기' : '고치기', () => make({ qid: z.id }), st === 'check'))),
      h('div', { class: 'zq-seg2' }, h('span', { class: 'zq-hint' }, run === undefined ? '' : run ? `마지막으로 낸 날 ${day(run.createdAt)}` : only ? '낱말 카드' : '아직 내지 않았어요'),
        left ? h('span', { class: 'zq-hint' }, '확인하면 낼 수 있어요') : st === 'open' ? b('이어서 하기', () => give(z.id, run.runId), true) : b(run ? '다시 내주기' : '내주기', () => give(z.id), st === 'give')),
      h('div', { class: 'zq-seg3' }, run ? [h('p', { class: 'zq-rate' }, rate == null ? h('span', { class: 'zq-hint' }, rates.has(run.runId) ? '낸 답이 없어요' : '') : [h('span', { class: 'zq-hint' }, '반 정답률 '), h('b', {}, `${rate}%`)]), b('결과 보기', () => results(z.id, run.runId, run.status === 'open'), st === 'done')] : h('span', { class: 'zq-hint' }, only ? '' : '내주면 여기에 보여요')));
  }
  function follow(li) {
    const id = li.dataset.q, path = `class_rooms/${rid}/quizzes/${id}/runs`;
    let stop = false, offRun = null, offSt = null, at = '';
    const again = () => { const z = quizzes?.find(q => q.id === id); if (!stop && z && li.isConnected && !li.contains(document.activeElement)) fill(li, z); else if (!stop && z) li.querySelector('.zq-rate')?.replaceChildren(...rateText(rates.get(runs.get(id)?.runId))); };
    rowOffs.set(id, () => { stop = true; offRun?.(); offSt?.(); });
    api.watchQuery(path, { orderBy: ['createdAt', 'desc'], limit: 1 }, d => {
      if (stop) return;
      const run = d[0] ? { ...d[0], runId: d[0].id } : null;
      runs.set(id, run); again();
      if (!run) return;
      const rev = [run.runId, run.status, (run.voided || []).length, run.stats?.answered, run.stats?.correctRate].join(':');
      if (at === rev) return;
      at = rev;
      offSt?.(); offSt = null;
      // 정답률: 서버가 회차에 적어 주면(stats) 그것을, 없으면 학생 결과를 읽어 센다. 끝난 회차는 한 번만 읽는다
      if (run.stats) { rates.set(run.runId, run.stats.answered ? Math.round(run.stats.correctRate * 100) : null); return again(); }
      if (run.status !== 'open' && rates.has(run.runId)) return;
      let once = false, off = null;
      api.watchQuery(`${path}/${run.runId}/students`, {}, s => { if (stop || at !== rev) return; rates.set(run.runId, classRate(run, gridOf(run, s))); again(); if (run.status !== 'open') { once = true; off?.(); } }, () => {})
        .then(f => { off = f; if (stop || once || at !== rev) f?.(); else offSt = f; }).catch(() => {});
    }, () => {}).then(f => { if (stop) f?.(); else offRun = f; }).catch(() => {});
  }
  const rateText = r => r == null ? [h('span', { class: 'zq-hint' }, '낸 답이 없어요')] : [h('span', { class: 'zq-hint' }, '반 정답률 '), h('b', {}, `${r}%`)];

  root.append(h('p', { class: 'zq-hint zq' }, '퀴즈를 여는 중…'));
  (async () => {
    try {
      if (!lid) await api.teacherEnterRoom(rid);
      if (dead) return;
      home();
      const f = await api.watchQuery(`class_rooms/${rid}/quizzes`, { orderBy: ['updatedAt', 'desc'], limit: PAGE }, d => { if (dead) return; quizzes = d; drawList(); }, () => { if (!dead) drawList(true); });
      if (dead) f?.(); else offs.push(f);
    } catch (e) { if (!dead) root.replaceChildren(h('div', { class: 'zq' }, h('div', { class: 'zq-stage zq-end' }, theme('oops'), h('h2', {}, '퀴즈를 열지 못했어요'), h('p', {}, errText(e))))); }
  })();
  return { destroy() { dead = true; stopRows(); part?.destroy(); for (const f of offs) { try { f?.(); } catch { /* 무시 */ } } offs = []; root.remove(); } };
}

const svg = d => `<svg viewBox="0 0 48 48" width="56" height="56" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const PIC = {
  auto: svg('<path d="M10 6h16l8 8v12M10 6v34h12"/><path d="M16 20h12M16 27h7"/><path d="M34 28l2.6 6.4L43 37l-6.4 2.6L34 46l-2.6-6.4L25 37l6.4-2.6z"/>'),
  hand: svg('<path d="M30 8l10 10-22 22H8V30z"/><path d="M25 13l10 10"/>')
};
