// 선생님 전용 퀴즈 결과.
//   mountQuizResults(el, { rid, qid, runId, api, live?, who?, onAgain?, onBack? }) → { destroy() }
//   첫 화면은 문제별(별명 없음)이다. 교실 TV 에 떠 있을 수 있어 학생별 표는 '학생별로 보기'를 눌러야 편다. who 가 true 면 학생별부터 연다
//   live 가 true 이거나 회차가 아직 열려 있으면 실시간으로 바뀐다. 화면에 보이는 동안만 듣는다.
//   onAgain({ qid, title, count }) : '많이 틀린 문제만 다시 내기'로 새 꾸러미가 만들어졌을 때
// 학생은 번호 차례로만 놓는다(점수로 줄 세우지 않음). 맞음, 틀림, 안 냄은 색과 기호 둘 다로 나타낸다.
// 읽는 길: quizzes/{qid}, runs/{runId}, runs/{runId}/students, seats(모두 교사 읽기 규칙이 있는 길).
// 실시간 회차의 학생별 답은 서버가 결과 문서에 적지 않아(맞음과 점수만) 보기별 분포는 tally 길이 있을 때만 보인다.
import { h, toast, errText } from './ui.js';
import { theme, retap, focusTo, answerText } from './quiz-cards.js';
import { distRows, perItem } from './quiz-host.js';

const HARD = 0.6;   // 반에서 맞힌 비율이 이보다 낮으면 '많이 틀린 문제'

// 회차의 문제: 보이는 글은 회차에 고정된 것, 정답은 원본(같은 문제일 때) 또는 마감 뒤 공개된 것
export function runItems(quiz, run, students = []) {
  const reveal = students.find(s => s.reveal)?.reveal;
  return Array.from({ length: run?.count || 0 }, (_, i) => {
    const src = quiz?.items?.[i], it = run.items?.[i] || src || { type: '', q: '' }, same = src && src.q === it.q && src.type === it.type;
    return { ...it, answer: reveal?.[i]?.answer ?? (same ? src.answer : undefined), explain: reveal?.[i]?.explain ?? (same ? src.explain : '') ?? '' };
  });
}
// 표: 번호 차례. 결과 문서는 있는데 번호를 새 학생이 쓰는 일이 있어 sid 마다 한 줄씩 둔다
export function gridOf(run, students, seats = []) {
  const n = run.count, part = s => (run.mode === 'live' ? s.live : s.answers) || {}, seen = new Set();
  const rows = students.map(s => { seen.add(Number(s.no)); return { id: s.id || String(s.no), no: Number(s.no), cells: Array.from({ length: n }, (_, i) => part(s)[i] || null) }; });
  for (const s of seats) if (s.nick && !seen.has(Number(s.id))) rows.push({ id: 'seat' + s.id, no: Number(s.id), cells: Array(n).fill(null) });
  const nick = Object.fromEntries(seats.map(s => [Number(s.id), s.nick]));
  return rows.map(r => ({ ...r, nick: nick[r.no] || '', done: r.cells.filter(Boolean).length })).sort((a, b) => a.no - b.no);
}
// 반 정답률: 낸 답 가운데 맞은 답. 뺀 문제는 세지 않는다. 낸 답이 없으면 null
export function classRate(run, rows) {
  const out = run.voided || [], got = rows.flatMap(r => r.cells.filter((c, i) => c && !out.includes(i)));
  return got.length ? Math.round(got.filter(c => c.ok).length / got.length * 100) : null;
}
// 많이 틀린 문제 번호: 맞힌 비율이 낮은 것부터. 뺀 문제와 아무도 안 낸 문제는 뺀다
export function hardOnes(run, students) {
  const out = run.voided || [];
  return perItem(run.count, students, run.mode).filter(r => r.n && !out.includes(r.idx) && r.ok / r.n < HARD).sort((a, b) => a.ok / a.n - b.ok / b.n).map(r => r.idx);
}

// 문제별 줄(별명 없음): 많이 틀린 것부터, 아무도 안 낸 문제와 뺀 문제는 뒤로
export function itemLines(run, students, items) {
  const voided = run.voided || [];
  return perItem(run.count, students, run.mode).map(r => {
    const out = voided.includes(r.idx);
    return { idx: r.idx, q: items[r.idx]?.q || '', n: r.n, ok: r.ok, rate: r.n ? Math.round(r.ok / r.n * 100) : null, hard: !out && r.n > 0 && r.ok / r.n < HARD, out };
  }).sort((a, b) => a.out - b.out || (a.rate ?? 101) - (b.rate ?? 101) || a.idx - b.idx);
}

export function mountQuizResults(el, { rid, qid, runId, api, live = false, who = false, onAgain, onBack }) {
  const root = h('section', { class: 'zq zq-res', 'aria-label': '퀴즈 결과' });
  el.replaceChildren(root);
  let dead = false, quiz = null, run = null, students = [], seats = [], got = { quiz: false, run: false, st: false }, offs = [], on = false, offTimer = 0, pick = null, cur = null, tallies = {}, tallyOn = true, seen = true, saved = null;
  const base = `class_rooms/${rid}/quizzes/${qid}`;
  root.append(h('p', { class: 'zq-hint' }, '결과를 불러오는 중…'));
  const open = () => run && (live || run.status === 'open');
  // 각자 풀기 마감 전: 학생이 아직 풀고 있어 교실 화면에 정답과 보기별 인원을 띄우지 않는다(A-L3)
  const hush = () => run.mode === 'self' && !run.revealedAt && run.status !== 'closed';

  // ---- 듣기: 보이는 동안만. 잠깐 가려진 것(20초 안쪽)은 끊지 않는다(다시 들으면 처음부터 다시 읽는다) ----
  function listen() {
    if (on || dead) return; on = true;
    const add = p => p.then(f => { if (dead || !on) f?.(); else offs.push(f); }).catch(() => bad());
    if (!got.quiz) add(api.watchDoc(base, d => { quiz = d; got.quiz = true; draw(); }, bad));
    add(api.watchDoc(`${base}/runs/${runId}`, d => { run = d; got.run = true; draw(); }, bad));
    add(api.watchQuery(`${base}/runs/${runId}/students`, {}, d => { students = d; got.st = true; tallies = {}; draw(); }, bad));
    if (!seats.length) add(api.watchQuery(`class_rooms/${rid}/seats`, {}, d => { seats = d; draw(); }, () => {}));
  }
  function unlisten() { on = false; for (const f of offs) { try { f?.(); } catch { /* 무시 */ } } offs = []; }
  const bad = () => { if (!dead && !got.run) root.replaceChildren(h('div', { class: 'zq-stage zq-end' }, theme('oops'), h('h2', { class: 'zq-huge' }, '결과를 불러오지 못했어요'), h('p', {}, '잠시 뒤 다시 열어 주세요.'), onBack && btn('돌아가기', onBack))); };
  const visible = () => {
    clearTimeout(offTimer);
    if (!document.hidden && seen) return listen();
    offTimer = setTimeout(unlisten, 20000);
  };
  document.addEventListener('visibilitychange', visible);
  const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver(e => { seen = e.at(-1).isIntersecting; visible(); }) : null;
  io?.observe(el);

  const btn = (text, fn, cls = 'btn-plain') => h('button', { type: 'button', class: cls + ' zq-big', onclick: fn }, text);
  const MARK = { ok: ['✓', '맞음'], no: ['✕', '틀림'], none: ['–', '안 냄'], out: ['·', '점수에서 뺌'] };
  const kindOf = (c, i) => (run.voided || []).includes(i) ? 'out' : !c ? 'none' : c.ok ? 'ok' : 'no';

  // ---- 그리기. 표만 다시 그리고 고른 칸과 스크롤, 초점을 되살린다 ----
  let ui = null;
  function frame() {
    ui = { rate: h('b'), done: h('b'), doneName: h('span'), state: h('span', { class: 'zq-chip' }), swap: btn('', () => { who = !who; pick = null; draw(); retap(ui.table, 'zq-rise'); }), legend: h('p', { class: 'zq-legend' }, h('span', {}, '선생님만 보는 표예요'), Object.entries(MARK).slice(0, 3).map(([k, [m, t]]) => h('span', {}, h('i', { class: 'zq-cell is-' + k, 'aria-hidden': 'true' }, m), t))), table: h('div', { role: 'region' }), side: h('div', { class: 'zq-detail', 'aria-live': 'polite' }), again: btn('많이 틀린 문제만 다시 내기', again, 'btn-primary') };
    root.replaceChildren(
      h('div', { class: 'zq-head' }, onBack && btn('뒤로', onBack), h('h2', {}, run.title || quiz?.title || '퀴즈'), ui.state, h('span', { class: 'spacer' }), ui.again),
      h('div', { class: 'zq-stats' }, h('p', {}, h('span', {}, '반 정답률'), ui.rate), h('p', {}, ui.doneName, ui.done), h('span', { class: 'spacer' }), ui.swap), ui.legend,
      h('div', { class: 'zq-split' }, ui.table, ui.side));
    focusTo(root.querySelector('h2'));
  }
  function draw() {
    if (dead || !got.run || !got.st || !got.quiz) return;
    if (!run) return root.replaceChildren(h('p', { class: 'zq-hint' }, '결과가 없어요.'));
    if (!ui) frame();
    const rows = gridOf(run, students, seats), items = runItems(quiz, run, students), rate = classRate(run, rows), per = perItem(run.count, students, run.mode);
    const full = rows.filter(r => r.done >= run.count).length, some = rows.filter(r => r.done).length;
    ui.rate.textContent = rate === null ? '아직 없음' : `${rate}%`;
    // 실시간은 한 문제쯤 놓친 학생도 많아 '함께한 학생'으로 센다
    ui.doneName.textContent = run.mode === 'live' ? '함께한 학생' : '다 푼 학생'; ui.done.textContent = `${run.mode === 'live' ? some : full} / ${rows.length}명`;
    ui.state.textContent = open() && run.status === 'open' ? (run.mode === 'live' ? '진행 중' : '푸는 중') : '끝남';
    const hard = hardOnes(run, students); ui.again.hidden = !hard.length || !onAgain;
    const keep = [ui.table.scrollLeft, ui.table.scrollTop], act = document.activeElement?.dataset?.k;
    ui.swap.textContent = who ? '문제별로 보기' : '학생별로 보기'; ui.legend.hidden = !who;
    ui.table.className = who ? 'zq-grid' : 'zq-lines'; ui.table.setAttribute('aria-label', who ? '학생마다 문제마다 결과' : '문제마다 결과');
    if (who) ui.table.tabIndex = 0; else ui.table.removeAttribute('tabindex');
    if (!who) {
      const lines = itemLines(run, students, items);
      cur = pick || (lines[0]?.n ? 'q' + lines[0].idx : null);   // 고르기 전에는 가장 많이 틀린 문제를 펴 둔다
      ui.table.replaceChildren(h('ol', {}, lines.map(r => h('li', {}, h('button', { type: 'button', class: 'zq-line' + (r.hard ? ' is-hard' : ''), 'data-k': 'q' + r.idx, 'aria-pressed': String(cur === 'q' + r.idx), onclick: () => choose('q' + r.idx, true) },
        h('b', { class: 'zq-no' }, r.idx + 1), h('span', { class: 'zq-line-q' }, r.q), h('span', { class: 'zq-line-n' }, r.out ? '점수에서 뺌' : r.n ? `${r.n}명 가운데 ${r.ok}명 맞음` : '낸 답 없음'),
        h('span', { class: 'zq-meter', 'aria-hidden': 'true' }, h('i', { style: `transform:scaleX(${r.out ? 0 : (r.rate || 0) / 100})` })))))));
      if (act) ui.table.querySelector(`[data-k="${CSS.escape(act)}"]`)?.focus({ preventScroll: true });
      return side(rows, items, per, hard);
    }
    cur = pick;
    const head = h('tr', {}, h('th', { scope: 'col' }, '학생'), items.map((it, i) => h('th', { scope: 'col' }, h('button', { type: 'button', class: 'zq-hd', 'data-k': 'q' + i, 'aria-pressed': String(pick === 'q' + i), 'aria-label': `${i + 1}번 문제 자세히. ${per[i].n ? `${per[i].n}명 가운데 ${per[i].ok}명 맞음` : '낸 답 없음'}`, onclick: () => choose('q' + i) }, `${i + 1}`, h('small', {}, (run.voided || []).includes(i) ? '뺌' : per[i].n ? `${Math.round(per[i].ok / per[i].n * 100)}%` : '–')))));
    const body = rows.map(r => h('tr', {}, h('th', { scope: 'row' }, h('button', { type: 'button', class: 'zq-hd zq-who', 'data-k': 's' + r.id, 'aria-pressed': String(pick === 's' + r.id), onclick: () => choose('s' + r.id) }, h('b', {}, r.no), h('span', {}, r.nick || '학생'))), r.cells.map((c, i) => { const k = kindOf(c, i); return h('td', {}, h('span', { class: 'zq-cell is-' + k, role: 'img', 'aria-label': MARK[k][1] }, MARK[k][0])); })));
    ui.table.replaceChildren(rows.length ? h('table', {}, h('thead', {}, head), h('tbody', {}, body)) : h('p', { class: 'zq-hint' }, '아직 들어온 학생이 없어요.'));
    [ui.table.scrollLeft, ui.table.scrollTop] = keep;
    if (act) ui.table.querySelector(`[data-k="${CSS.escape(act)}"]`)?.focus({ preventScroll: true });
    side(rows, items, per, hard);
  }
  function choose(k, stay) { pick = pick === k && !stay ? null : k; draw(); retap(ui.side, 'zq-rise'); if (pick) ui.side.scrollIntoView({ block: 'nearest' }); }

  function side(rows, items, per, hard) {
    if (cur?.[0] === 'q') return itemSide(Number(cur.slice(1)), items, per);
    if (pick?.[0] === 's') { const r = rows.find(x => 's' + x.id === pick); if (r) return whoSide(r, items); }
    // 아무것도 고르지 않았을 때: 다음에 할 일이 보이게 많이 틀린 문제부터
    ui.side.replaceChildren(...(hard.length
      ? [h('h3', {}, '한 번 더 다루면 좋은 문제'), h('ul', { class: 'zq-plain' }, hard.slice(0, 5).map(i => h('li', {}, h('button', { type: 'button', class: 'zq-linkrow', onclick: () => choose('q' + i) }, h('b', {}, `${i + 1}번`), h('span', {}, items[i].q), h('em', {}, `${per[i].n}명 가운데 ${per[i].ok}명 맞음`)))))]
      : [h('h3', {}, per.some(p => p.n) ? '모두 고르게 잘 풀었어요' : '답을 기다리고 있어요'), h('p', { class: 'zq-hint' }, '문제 번호나 학생을 누르면 자세히 보여요.')]));
  }
  async function itemSide(i, items, per) {
    const it = items[i], p = per[i];
    let dist = run.mode === 'self' ? p.dist : tallies[i];
    const paint = () => {
      const quiet = hush() || (run.status === 'open' && !p.n);   // 다 같이 풀기에서 아직 안 연 문제의 정답도 가린다
      const rows = !quiet && dist && it.answer !== undefined ? distRows(it, it.answer, dist) : null, max = Math.max(1, ...(rows || []).map(r => r.n));
      const wrong = rows?.filter(r => !r.right && r.n).sort((a, b) => b.n - a.n)[0];
      ui.side.replaceChildren(...[
        h('h3', {}, `${i + 1}번`), h('p', { class: 'zq-detail-q' }, it.q),
        h('p', {}, p.n ? `${p.n}명 가운데 ${p.ok}명이 맞혔어요.` : '아직 낸 답이 없어요.'),
        wrong && h('p', { class: 'zq-note' }, '많이 고른 다른 답: ', h('b', {}, `${it.type === 'mc' ? `${Number(wrong.key) + 1}번 ` : ''}${wrong.text}`), `, ${wrong.n}명`),
        rows ? h('ul', { class: 'zq-bars' }, rows.map(r => h('li', { class: r.right ? 'is-right' : '' }, h('span', { class: 'zq-fillbar', style: `--v:${r.n / max}`, 'aria-hidden': 'true' }), h('span', {}, r.text), r.right && h('em', {}, '✓ 정답'), h('b', {}, `${r.n}명`))))
          : quiet ? h('p', { class: 'zq-hint' }, '정답과 보기별 인원은 마감한 뒤에 보여요.') : it.answer !== undefined && h('p', {}, '정답: ', h('b', {}, answerText(it))),
        !quiet && it.explain && h('p', { class: 'zq-hint' }, it.explain)].filter(Boolean));
    };
    paint();
    if (run.mode === 'live' && (it.type === 'mc' || it.type === 'ox') && !dist && tallyOn && p.n) {
      tallies[i] = null;
      try { const t = await api.teacherCall('GET', `/rooms/${encodeURIComponent(rid)}/quizzes/${encodeURIComponent(qid)}/runs/${encodeURIComponent(runId)}/tally?idx=${i}`); tallies[i] = t.dist; if (!dead && cur === 'q' + i) { dist = t.dist; paint(); } }
      catch (e) { if (e.status === 404) tallyOn = false; }
    }
  }
  function whoSide(r, items) {
    const look = r.cells.map((c, i) => [kindOf(c, i), i]).filter(([k]) => k === 'no').map(([, i]) => i);
    const left = r.cells.map((c, i) => [kindOf(c, i), i]).filter(([k]) => k === 'none').length;
    ui.side.replaceChildren(h('h3', {}, `${r.no}번 ${r.nick}`),
      h('p', { class: look.length ? 'zq-note' : '' }, !r.done ? '아직 낸 답이 없어요.' : look.length ? ['다시 볼 문제: ', h('b', {}, look.map(i => `${i + 1}번`).join(', '))] : left ? '지금까지 낸 문제는 모두 맞혔어요.' : '모두 맞혔어요.'),
      h('ol', { class: 'zq-plain' }, items.map((it, i) => {
        const c = r.cells[i], k = kindOf(c, i);
        return h('li', { class: 'zq-ans' }, h('span', { class: 'zq-cell is-' + k, role: 'img', 'aria-label': MARK[k][1] }, MARK[k][0]), h('div', {}, h('p', {}, h('b', {}, `${i + 1}번 `), it.q), c && c.a !== undefined && h('p', { class: 'zq-hint' }, `낸 답: ${answerText(it, c.a)}`), k === 'no' && !hush() && it.answer !== undefined && h('p', { class: 'zq-hint' }, `정답: ${answerText(it)}`)));
      })));
  }

  // 많이 틀린 문제만 새 꾸러미로. 선생님이 이미 확인하고 냈던 문제라 확인 표시를 그대로 둔다
  async function again() {
    if (saved) return onAgain?.(saved);
    const all = runItems(quiz, run, students), items = hardOnes(run, students).sort((a, b) => a - b).map(i => all[i]).filter(it => it.answer !== undefined).map(it => ({ type: it.type, q: it.q, ...(it.choices ? { choices: it.choices } : {}), answer: it.answer, explain: it.explain, evidence: it.evidence, checked: true }));
    if (!items.length) return toast('다시 낼 문제를 만들지 못했어요. 회차를 마감한 뒤 다시 눌러 주세요.');
    ui.again.disabled = true;
    try {
      const title = `${(run.title || quiz.title).replace(/ 다시 풀기$/, '').slice(0, 50)} 다시 풀기`;
      const r = await api.teacherCall('POST', `/rooms/${encodeURIComponent(rid)}/quizzes`, { title, items });
      saved = { qid: r.qid, title, count: items.length };
      if (!dead) onAgain?.(saved);
    } catch (e) { if (!dead) toast(errText(e), undefined, { error: true }); }
    ui.again.disabled = false;
  }

  listen();
  return { destroy() { dead = true; clearTimeout(offTimer); document.removeEventListener('visibilitychange', visible); io?.disconnect(); unlisten(); root.remove(); } };
}
