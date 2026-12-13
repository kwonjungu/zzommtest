// 선생님 퀴즈 진행 화면.
//   mountQuizHost(el, { lid, rid, qid, runId?, api, onEnd, onRun? }) → { destroy() }
//   onRun({qid, runId, mode}) 회차가 만들어진 순간(학생 화면에 알릴 때 쓴다), onEnd({mode, qid, runId, finished}) 나갈 때
// 실시간: 응답 수, 마감, 정답과 보기별 분포, 다음. 많이 고른 답이 먼저고 순위는 눌러야 보인다(위 5명 별명만).
// 보기별 분포와 마감 전 응답 수는 서버의 GET …/runs/{runId}/tally 를 쓴다. 그 길이 없으면 감추고 맞힌 수만 보여 준다.
import { h, toast, errText, kstText } from './ui.js';
import { sizeOf, makeClock, timerView, burst, theme, badge, retap, focusTo, answerText, countText, toCards, mountWordCards } from './quiz-cards.js';

const SECONDS = [10, 20, 30, 60];
const norm = s => String(s ?? '').toLowerCase().replace(/\s+/g, '');

// 분포 {답: 수} → 화면 줄. 보기형은 보기 차례 그대로, 짧은 답은 맞은 답을 묶고 나머지는 많은 순서로
export function distRows(item, answer, dist = {}) {
  if (item.type !== 'short') {
    const opts = item.type === 'mc' ? item.choices.map((t, i) => [String(i), t]) : [['O', 'O'], ['X', 'X']];
    return opts.map(([k, text], i) => ({ key: k, text, n: Number(dist[Array.isArray(dist) ? i : k]) || 0, right: k === String(answer) }));
  }
  const rights = [answer].flat().map(norm), by = new Map();
  for (const [k, n] of Object.entries(dist)) { const id = rights.includes(norm(k)) ? '#' : norm(k); const r = by.get(id) || { key: id, text: id === '#' ? answerText(item, answer) : k, n: 0, right: id === '#' }; r.n += Number(n) || 0; by.set(id, r); }
  if (!by.has('#')) by.set('#', { key: '#', text: answerText(item, answer), n: 0, right: true });
  return [...by.values()].sort((a, b) => b.right - a.right || b.n - a.n);
}
// 가장 많이 고른 답 한 줄
export function topLine(item, rows) {
  const max = Math.max(0, ...rows.map(r => r.n));
  if (!max) return '아직 낸 답이 없어요';
  const top = rows.filter(r => r.n === max), name = r => item.type === 'mc' ? `${Number(r.key) + 1}번` : item.type === 'ox' ? r.text : `'${r.text}'`;
  return top.length > 1 ? `${top.slice(0, 3).map(name).join(', ')}에 똑같이 ${max}명씩 답했어요` : `${name(top[0])}에 가장 많이 답했어요. ${max}명`;
}
// 순위: 학생 결과 문서(번호, 점수)와 좌석 별명으로 위 5명. 결과를 못 읽으면 서버가 준 순위를 쓴다
// 작은 반에서 꼴찌가 드러나지 않게 뒤쪽 두 명은 늘 뺀다(다섯 명 반이면 위 세 명까지)
export function topFive(students, nicks, ranking) {
  const list = students?.length ? students.map(s => ({ nick: nicks[s.no] || '친구', score: Number(s.score) || 0 })) : (ranking || []).map(r => ({ nick: r.nick, score: r.score }));
  const top = list.filter(x => x.score > 0).sort((a, b) => b.score - a.score).slice(0, students?.length ? Math.max(1, Math.min(5, students.length - 2)) : 5);
  return top.map(x => ({ ...x, place: 1 + top.filter(y => y.score > x.score).length }));   // 점수가 같으면 같은 등수
}
// 문제마다 낸 수와 맞힌 수, (각자 풀기는) 고른 답 분포
export function perItem(count, students, mode) {
  return Array.from({ length: count }, (_, i) => {
    const got = students.map(s => (mode === 'live' ? s.live : s.answers)?.[i]).filter(Boolean), dist = {};
    for (const g of got) if (g.a !== undefined) dist[g.a] = (dist[g.a] || 0) + 1;
    return { idx: i, n: got.length, ok: got.filter(g => g.ok).length, dist };
  });
}
// 마감 고르기(각자 풀기). 지난 시각이나 너무 가까운 시각은 뺀다
export function closeChoices(now = Date.now()) {
  const at = (d, hh) => { const x = new Date(now); x.setDate(x.getDate() + d); x.setHours(hh, 0, 0, 0); return x.getTime(); };
  return [['40분 뒤', now + 40 * 60000], ['오늘 밤 9시', at(0, 21)], ['내일 아침 9시', at(1, 9)], ['일주일 뒤', now + 7 * 86400000]].filter(([, t]) => t > now + 20 * 60000);
}

// 이어 연 회차를 학생 화면에 다시 알릴지: 열린 각자 풀기, 또는 지금 수업(lid)에서 낸 실시간 회차만
export const shouldAnnounce = (run, lid) => !!run && run.status === 'open' && (run.mode === 'self' || (run.mode === 'live' && !!lid && run.lid === lid));

export function mountQuizHost(el, { lid, rid, qid, runId = '', api, onEnd, onRun }) {
  const root = h('section', { class: 'zq zq-host', 'aria-label': '퀴즈 진행' });
  el.replaceChildren(root);
  let dead = false, quiz = null, run = null, mode = '', child = null, timer = null, poll = null, offs = [], students = [], nicks = {}, gotStudents = false, waits = [];
  const R = `/rooms/${encodeURIComponent(rid)}/quizzes/${encodeURIComponent(qid)}`;
  const call = (m, p, b) => api.teacherCall(m, R + p, b);
  const watch = (path, fn, bad) => api.watchDoc(path, d => { if (!dead) fn(d); }, () => { if (!dead) bad?.(); }).then(f => { if (dead) f?.(); else offs.push(f); }).catch(e => { if (!dead) bad?.(e); });
  const stopTimer = () => { timer?.stop(); timer = null; clearInterval(poll); poll = null; };
  const btn = (text, fn, cls = 'btn-plain') => {
    const b = h('button', { type: 'button', class: cls + ' zq-big', onclick: async () => {
      if (b.getAttribute('aria-busy')) return;
      b.setAttribute('aria-busy', 'true'); b.disabled = true;
      try { await fn(b); } catch (e) { if (!dead) toast(errText(e), undefined, { error: true }); }
      b.removeAttribute('aria-busy'); b.disabled = false;
    } }, text);
    return b;
  };
  const leave = finished => { onEnd?.({ mode, qid, runId, finished }); };
  const head = (...n) => h('div', { class: 'zq-head' }, ...n);
  const paint = (cls, ...n) => { root.className = 'zq zq-host ' + cls; root.replaceChildren(...n.filter(Boolean)); };
  const oops = (title, text) => paint('', h('div', { class: 'zq-stage zq-end' }, theme('oops'), h('h2', { class: 'zq-huge' }, title), h('p', {}, text), btn('돌아가기', () => leave(false), 'btn-primary')));

  // ---- 방식 고르기 ----
  function lobby() {
    stopTimer();
    const items = quiz.items || [], pairs = items.filter(i => i.type === 'pair').length, left = items.filter(i => i.checked !== true).length;
    const cards = toCards(quiz);
    const why = left ? `아직 확인하지 않은 문제가 ${left}개 있어요. 고치기에서 확인해 주세요.` : pairs && pairs < items.length ? '낱말 문제가 섞여 있어요. 고치기에서 저장하면 낱말만 따로 담아요.' : pairs ? '낱말 꾸러미라 낱말 카드로만 쓸 수 있어요.' : '';
    const pick = (name, text, icon, fn, off) => h('button', { type: 'button', class: 'zq-mode', 'aria-disabled': off ? 'true' : null, onclick: () => off ? toast(off) : fn() }, h('span', { class: 'zq-mode-pic', 'aria-hidden': 'true', html: icon }), h('b', {}, name), h('span', {}, text));
    const t = h('h2', { class: 'zq-huge' }, quiz.title);
    paint('zq-lobby', h('div', { class: 'zq-stage' }, t, h('p', { class: 'zq-hint' }, countText(items)),
      h('div', { class: 'zq-modes' },
        pick('다 같이 풀기', '한 문제씩 함께 풀고 바로 확인해요', PIC.live, setupLive, why || (lid ? '' : '수업을 열면 다 같이 풀 수 있어요.')),
        pick('각자 풀기', '자기 속도로 풀고 마감 뒤에 정답을 봐요', PIC.self, setupSelf, why),
        pick('낱말 카드', '이 화면에서 뒤집고 짝을 맞춰요', PIC.cards, startCards, cards.length ? '' : '카드로 볼 문제가 없어요.')),
      why && h('p', { class: 'zq-note' }, why)),
    h('div', { class: 'zq-foot' }, btn('돌아가기', () => leave(false))));
    focusTo(t);
  }
  const choiceRow = (label, list, start, onPick) => {
    const row = h('div', { class: 'zq-pills', role: 'group', 'aria-label': label });
    for (const [text, v] of list) row.append(h('button', { type: 'button', class: 'zq-pill', 'aria-pressed': String(v === start), onclick: e => { for (const b of row.children) b.setAttribute('aria-pressed', String(b === e.currentTarget)); onPick(v); } }, text));
    return row;
  };
  const setup = (title, label, row, text, go) => { const b = btn(text, go, 'btn-primary'); paint('zq-lobby', h('div', { class: 'zq-stage zq-end' }, h('h2', { class: 'zq-huge' }, title), h('p', { class: 'zq-hint' }, label), row), h('div', { class: 'zq-foot' }, btn('뒤로', lobby), b)); retap(root.firstChild, 'zq-in'); focusTo(b); };
  function setupLive() {
    let sec = 20;
    setup('다 같이 풀기', '한 문제에 몇 초 줄까요?', choiceRow('문제마다 시간', SECONDS.map(s => [`${s}초`, s]), sec, v => { sec = v; }), '시작', async () => {
      if (!runId) await create({ mode: 'live', lid, seconds: sec });
      await call('POST', `/runs/${runId}/next`, { from: -1 }); liveView();
    });
  }
  function setupSelf() {
    const list = closeChoices(); let at = list[0][1];
    setup('각자 풀기', '언제 마감할까요?', choiceRow('마감', list, at, v => { at = v; }), '학생에게 내기', async () => { await create({ mode: 'self', closeAt: at }); selfView(); });
  }
  async function create(body) {
    const r = await call('POST', '/runs', body);
    runId = r.runId; run = r.run; mode = body.mode; onRun?.({ qid, runId, mode }); listen();
  }
  function startCards() {
    mode = 'cards'; child?.destroy();
    const box = h('div', { class: 'zq-fill' });
    paint('zq-cardsmode', box, h('div', { class: 'zq-foot' }, btn('다른 방식', () => { child?.destroy(); child = null; lobby(); }), btn('끝내기', () => leave(true))));
    child = mountWordCards(box, { cards: toCards(quiz), kid: false });
  }
  // 학생 결과와 별명(순위, 푼 사람 수). 교사만 읽는 자료
  function listen() {
    if (listen.on === runId) return; listen.on = runId;
    const q = (path, opt, fn) => api.watchQuery(path, opt, d => { if (!dead) fn(d); }, () => {}).then(f => { if (dead) f?.(); else offs.push(f); }).catch(() => {});
    q(`class_rooms/${rid}/quizzes/${qid}/runs/${runId}/students`, {}, d => { students = d; gotStudents = true; listen.draw?.(); });
    q(`class_rooms/${rid}/seats`, {}, d => { nicks = Object.fromEntries(d.map(s => [s.id, s.nick])); listen.draw?.(); });
  }

  // ---- 순위: 눌러야 보인다 ----
  function rankBox(live) {
    const top = topFive(gotStudents ? students : null, nicks, live?.ranking);
    return h('ol', { class: 'zq-rank', 'aria-label': '순위' }, top.length ? top.map((r, i) => h('li', { style: `animation-delay:${i * 80}ms` }, h('span', { class: 'zq-no' }, r.place), h('b', {}, r.nick), h('span', {}, `${r.score}점`))) : h('li', {}, '아직 점수가 없어요.'));
  }
  function rankBtn(where, live) {
    const b = btn('순위 보기', () => { const old = where.querySelector('.zq-rank'); if (old) { old.remove(); b.textContent = '순위 보기'; } else { where.append(rankBox(live())); b.textContent = '순위 숨기기'; } });
    return b;
  }
  const voidIdx = async idx => {
    if (!window.confirm(`${idx + 1}번 문제를 점수에서 뺄까요? 다시 넣을 수 없어요.`)) return false;
    const r = await call('POST', `/runs/${runId}/void`, { idx }); run = { ...run, voided: r.voided }; toast('점수에서 뺐어요.'); return true;
  };

  // ================= 다 같이 실시간 =================
  function liveView() {
    mode = 'live';
    let cur = '', stage = '', last = null, answered = null, tallyOn = true, ui = null, closing = false, first = true;
    paint('', h('div', { class: 'zq-stage zq-end' }, h('p', { class: 'zq-hint' }, '문제를 여는 중…')));
    const tally = async () => {
      if (!tallyOn || !last) return null;
      const idx = last.idx;
      try { const t = await call('GET', `/runs/${runId}/tally?idx=${idx}`); return last.idx === idx ? t : null; }
      catch (e) { if (e.status === 404) tallyOn = false; return null; }
    };
    const count = () => { if (!ui || stage !== 'ask') return; ui.count.textContent = answered == null ? '' : `${answered}명이 답했어요`; };
    function ask(d, fresh) {
      stopTimer(); stage = 'ask'; closing = false; answered = null; last = d;
      const it = d.item, clock = makeClock(d, { fresh });
      const close = btn('마감하고 정답 보기', shut, 'btn-primary');
      timer = timerView(clock, { onZero: () => { if (stage === 'ask') waits.push(setTimeout(() => { if (!dead && stage === 'ask') shut().catch(e => toast(errText(e), undefined, { error: true })); }, 600)); } });
      const opts = it.type === 'mc' ? it.choices : it.type === 'ox' ? ['O', 'X'] : null;
      ui = { count: h('strong', { class: 'zq-count', role: 'status' }), tiles: [], board: h('div', { class: 'zq-card' }), foot: h('div', { class: 'zq-foot' }) };
      ui.top = h('p', { class: 'zq-top', hidden: true });
      ui.q = h('h2', { class: 'zq-q' + sizeOf(it.q) }, it.q);
      ui.list = opts ? h('div', { class: 'zq-choices' + (it.type === 'ox' ? ' zq-choices--ox' : '') + (opts.length === 3 ? ' is-odd' : '') }, opts.map((t, i) => {
        const bar = h('span', { class: 'zq-fillbar', 'aria-hidden': 'true' }), n = h('span', { class: 'zq-tags' });
        const x = h('div', { class: 'zq-choice' }, bar, it.type === 'mc' && badge(i), h('span', { class: 'zq-choice-text' }, t), n); ui.tiles.push({ x, bar, n }); return x;
      })) : h('p', { class: 'zq-hint' }, '학생 화면에 답을 적고 있어요.');
      ui.more = h('div', { class: 'zq-more' });
      ui.board.append(ui.top, ui.q, ui.list, ui.more);
      ui.foot.append(ui.count, h('span', { class: 'spacer' }), close);
      paint('', head(h('span', { class: 'zq-where' }, `${d.idx + 1} / ${d.total}`), timer.el, quitBtn()), ui.board, ui.foot);
      retap(ui.board, 'zq-in'); focusTo(close);
      const ping = async () => { if (document.hidden || stage !== 'ask') return; const t = await tally(); if (t && stage === 'ask') { answered = Number(t.answered) || 0; count(); } };
      ping(); poll = setInterval(ping, 2000);
    }
    // 그만하기: 회차를 닫아 홈에서 다시 내줄 수 있게 한다(D3)
    const quitBtn = () => btn('그만하기', async () => { if (window.confirm('퀴즈를 여기서 그만할까요? 남은 문제는 풀지 않아요.')) { stage = 'end'; stopTimer(); await call('POST', `/runs/${runId}/close`, {}); leave(false); } }, 'btn-link');
    async function shut() { if (closing) return; closing = true; try { await call('POST', `/runs/${runId}/reveal`, {}); } finally { closing = false; } }
    async function reveal(d) {
      stopTimer(); stage = 'done'; last = d;
      const it = d.item, lastOne = d.idx + 1 >= d.total, more = ui.more;
      root.classList.add('is-revealed');
      const go = btn(lastOne ? '결과 보기' : '다음 문제', async () => { const r = await call('POST', `/runs/${runId}/next`, { from: d.idx }); if (r.finished) finish(); }, 'btn-primary');
      const drop = btn('잘못 낸 문제 빼기', async b => { if (await voidIdx(d.idx)) { b.replaceWith(h('span', { class: 'zq-chip' }, '점수에서 뺀 문제')); } });
      if (d.voided) { ui.top.hidden = false; ui.top.textContent = '답을 잃어버려 이 문제는 점수에서 뺐어요'; ui.foot.replaceChildren(h('span', { class: 'spacer' }), go); return focusTo(go); }
      ui.foot.replaceChildren(rankBtn(more, () => last), (run?.voided || d.voidedIdx || []).includes(d.idx) ? h('span', { class: 'zq-chip' }, '점수에서 뺀 문제') : drop, h('span', { class: 'spacer' }), go);
      const c = d.counts || { answered: 0, correct: 0 };
      // 정답 표시는 바로, 분포는 받는 대로
      ui.tiles.forEach((t, i) => { const right = it.type === 'mc' ? i === Number(d.answer) : (i ? 'X' : 'O') === d.answer; t.x.classList.toggle('is-right', right); if (right) t.n.replaceChildren(h('b', {}, '✓ 정답')); });
      ui.top.hidden = false; ui.top.replaceChildren(h('b', {}, c.answered ? `${c.answered}명 가운데 ${c.correct}명이 맞혔어요` : '낸 답이 없어요')); retap(ui.top, 'zq-rise');
      if (!ui.tiles.length) ui.list.replaceWith(ui.list = h('p', { class: 'zq-right' }, '정답 ', h('b', {}, answerText(it, d.answer))));
      if (d.explain) more.append(h('p', { class: 'zq-why' }, d.explain));
      focusTo(go);
      if (!ui.tiles.length) return;
      const t = await tally();
      if (!t?.dist || stage !== 'done' || last.idx !== d.idx) return;
      const rows = distRows(it, d.answer, t.dist), max = Math.max(1, ...rows.map(r => r.n));
      ui.top.replaceChildren(h('b', {}, topLine(it, rows)), h('span', {}, `${c.answered}명 가운데 ${c.correct}명이 맞혔어요`)); retap(ui.top, 'zq-rise');
      rows.forEach((r, i) => { const x = ui.tiles[i]; x.bar.style.setProperty('--v', r.n / max); x.n.replaceChildren(...[r.right && h('b', {}, '✓ 정답'), h('b', { class: 'is-n' }, `${r.n}명`)].filter(Boolean)); });
    }
    function finish() { if (stage === 'end') return; stage = 'end'; stopTimer(); summary(); }
    watch(`class_lessons/${lid}/quiz/live`, d => {
      if (!d || d.runId !== runId || stage === 'end') return;
      if (d.finished) return finish();
      const k = `${d.runId}:${d.idx}`;
      if (k !== cur) { cur = k; ask(d, !first || Date.now() - d.startAt < 2000); }
      first = false; last = d;
      if (d.done && stage !== 'done') reveal(d);
    }, () => oops('연결이 잠깐 끊겼어요', '퀴즈를 다시 열어 주세요.'));
  }

  // 학생별 결과는 따로 있는 화면을 이 자리에 편다(quiz-results.js 가 이 파일을 쓰므로 누를 때 불러온다)
  const perStudent = back => btn('학생별 결과', async () => {
    const { mountQuizResults } = await import('./quiz-results.js');
    if (dead) return;
    listen.draw = null;
    const box = h('div', { class: 'zq-fill' }); paint('zq-cardsmode', box);
    child = mountQuizResults(box, { rid, qid, runId, api, live: mode === 'self', who: true, onBack: () => { child?.destroy(); child = null; back(); } });
  });
  // ---- 끝난 뒤: 어려웠던 문제부터 ----
  function itemRows(live) {
    const rows = perItem(run.count, students, mode), out = run.voided || [];
    if (live) rows.sort((a, b) => (out.includes(a.idx) - out.includes(b.idx)) || (a.n ? a.ok / a.n : 2) - (b.n ? b.ok / b.n : 2) || a.idx - b.idx);
    return h('ol', { class: 'zq-items' }, rows.map(r => {
      const it = quiz.items[r.idx] || run.items?.[r.idx] || { q: '' }, off = out.includes(r.idx);
      // 각자 풀기 마감 전에는 보기별 인원과 정답 표시를 펴지 않는다: 학생이 아직 풀고 있는 교실 화면으로 정답이 새지 않게(A-L3)
      const open = mode === 'self' && (run.revealedAt || run.status === 'closed') && r.n > 0 && it.type && h('ul', { class: 'zq-others' }, distRows(it, it.answer, r.dist).map(x => h('li', { class: x.right ? 'is-right' : '' }, (x.right ? '✓ ' : '') + x.text, h('b', {}, `${x.n}명`))));
      const line = [h('b', { class: 'zq-items-no' }, `${r.idx + 1}번`), h('span', { class: 'zq-items-q' }, it.q), off ? h('span', { class: 'zq-chip' }, '점수에서 뺀 문제') : h('span', { class: 'zq-items-n' }, r.n ? `${r.n}명 가운데 ${r.ok}명 맞음` : '낸 답 없음'), h('span', { class: 'zq-meter', 'aria-hidden': 'true' }, h('i', { style: `transform:scaleX(${r.n ? r.ok / r.n : 0})` }))];
      return h('li', { class: off ? 'is-off' : '' }, h('details', { 'data-i': r.idx }, h('summary', {}, line), open || null, !off && h('div', { class: 'row' }, btn('잘못 낸 문제 빼기', async () => { if (await voidIdx(r.idx)) listen.draw?.(); }))));
    }));
  }
  function summary() {
    const list = h('div', { class: 'zq-scroll' }), rank = h('div', {});
    const good = h('h2', { class: 'zq-huge' }, '퀴즈가 끝났어요');
    const done = btn('끝내기', () => leave(true), 'btn-primary');
    paint('zq-sum', h('div', { class: 'zq-stage' }, h('div', { class: 'zq-sum-head' }, theme('done', 'is-small'), h('div', {}, good, h('p', { class: 'zq-hint' }, '많이 틀린 문제부터 보여요.'))), rank, list), h('div', { class: 'zq-foot' }, perStudent(summary), rankBtn(rank, () => null), h('span', { class: 'spacer' }), done));
    listen.draw = () => keepOpen(list, () => list.replaceChildren(itemRows(true))); listen.draw(); burst(root.firstChild, 24); focusTo(done);
  }
  // 새로 그려도 펼쳐 둔 줄은 펼친 채로
  function keepOpen(box, fn) { const open = [...box.querySelectorAll('details[open]')].map(d => d.dataset.i); fn(); for (const d of box.querySelectorAll('details')) if (open.includes(d.dataset.i)) d.open = true; }

  // ================= 각자 풀기 =================
  function selfView() {
    mode = 'self';
    const big = h('h2', { class: 'zq-huge', role: 'status' }), sub = h('p', { class: 'zq-hint' }), list = h('div', { class: 'zq-scroll' }), foot = h('div', { class: 'zq-foot' });
    paint('zq-sum', h('div', { class: 'zq-stage' }, big, sub, list), foot);
    let was = null;
    const draw = () => {
      const closed = !!run.revealedAt || run.status === 'closed', n = run.count;
      const full = students.filter(s => Object.keys(s.answers || {}).length >= n).length, some = students.filter(s => { const k = Object.keys(s.answers || {}).length; return k && k < n; }).length;
      big.textContent = run.status === 'halted' ? '이 회차는 멈췄어요. 다시 내 주세요' : closed ? '정답을 보여 줬어요' : full || some ? `다 푼 학생 ${full}명, 푸는 학생 ${some}명` : '학생 화면에 냈어요';
      sub.textContent = closed ? `다 푼 학생 ${full}명` : `${kstText(run.closeAt)}에 마감해요.`;
      keepOpen(list, () => list.replaceChildren(itemRows(false)));
      if (was !== closed) {
        was = closed;
        const main = closed ? btn('끝내기', () => leave(true), 'btn-primary') : btn('마감하고 정답 보여 주기', async () => { if (!window.confirm('지금 마감할까요? 학생은 더 답할 수 없고 정답과 풀이를 봐요.')) return; await call('POST', `/runs/${runId}/reveal`, {}); }, 'btn-primary');
        foot.replaceChildren(perStudent(selfView), !closed ? btn('나중에 마감하기', () => leave(false)) : '', h('span', { class: 'spacer' }), main); focusTo(main);
      }
    };
    listen.draw = draw; draw();
    if (selfView.on !== runId) { selfView.on = runId; watch(`class_rooms/${rid}/quizzes/${qid}/runs/${runId}`, d => { if (d) { run = d; listen.draw?.(); } }); }
  }

  // ---- 시작 ----
  paint('', h('div', { class: 'zq-stage zq-end' }, h('p', { class: 'zq-hint' }, '퀴즈를 여는 중…')));
  const once = path => new Promise((res, rej) => { let off = null, got = false; api.watchDoc(path, d => { if (got) return; got = true; res(d); off?.(); }, e => rej(e || new Error('denied'))).then(f => { off = f; if (got) f?.(); }, rej); });
  (async () => {
    try {
      quiz = await once(`class_rooms/${rid}/quizzes/${qid}`);
      if (runId) run = await once(`class_rooms/${rid}/quizzes/${qid}/runs/${runId}`);
    } catch { if (!dead) oops('퀴즈를 열지 못했어요', '잠시 뒤 다시 열어 주세요.'); return; }
    if (dead) return;
    if (!quiz) return oops('퀴즈가 없어요', '다른 퀴즈를 골라 주세요.');
    if (!run) { runId = ''; return lobby(); }
    mode = run.mode; listen();
    // 아직 열린 회차를 다음 수업에서 이어 열면 학생 화면에도 다시 알린다(R4-3: 마감이 내일인 각자 풀기를 이어 풀 길이 없었다)
    // 앞 수업의 실시간 회차는 이 수업에서 답할 수 없다(서버가 수업을 확인함). 각자 풀기와 이 수업의 실시간 회차만 알린다(R4-14)
    if (shouldAnnounce(run, lid)) onRun?.({ qid, runId, mode });
    if (mode === 'self') return selfView();
    if (run.status !== 'open') return summary();
    if (run.idx < 0) return setupLive();
    liveView();
  })();

  return { destroy() { dead = true; stopTimer(); waits.forEach(clearTimeout); child?.destroy(); for (const f of offs) { try { f?.(); } catch { /* 무시 */ } } offs = []; root.remove(); } };
}

// 방식 그림: 선 그림 세 개(글 없이도 무엇인지 보이게)
const svg = d => `<svg viewBox="0 0 64 48" width="96" height="72" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const PIC = {
  live: svg('<rect x="12" y="4" width="40" height="24" rx="4"/><path d="M27 12v8M32 9v11M37 14v6"/><circle cx="14" cy="40" r="4"/><circle cx="32" cy="40" r="4"/><circle cx="50" cy="40" r="4"/>'),
  self: svg('<rect x="6" y="8" width="14" height="24" rx="3"/><rect x="25" y="14" width="14" height="24" rx="3"/><rect x="44" y="6" width="14" height="24" rx="3"/><path d="M10 20l2 2 4-5M29 26l2 2 4-5M48 18l2 2 4-5"/>'),
  cards: svg('<rect x="10" y="10" width="26" height="32" rx="4" transform="rotate(-8 23 26)"/><rect x="28" y="8" width="26" height="32" rx="4" transform="rotate(8 41 24)"/><path d="M36 22h10M37 28h7"/>')
};
