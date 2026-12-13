// 퀴즈 화면 공통(문제 모양 바꾸기, 남은 시간, 맞혔을 때의 반응)과 낱말 카드(뒤집기, 섞기, 짝 맞추기).
//   toGameItems(quiz) → [{ question, options[2~4], answer(보기 번호, 0부터), why? }]   게임이 쓰는 모양
//   toCards(quiz)     → [{ front, back }]                                              낱말 카드가 쓰는 모양
//   mountWordCards(el, { cards, kid, onDone }) → { destroy() }
// 위 세 가지 바꾸기와 makeClock 은 화면 없이도 돈다(tests/quiz-ui.test.js).
import { h } from './ui.js';

// ================= 문제 모양 =================
// 서버 모양 {type, q, choices, answer(번호)} 과 AI 모양 {kind, question, choices, answer(글)} 을 한 모양으로 읽는다
const str = v => String(v ?? '').trim();
export function readItem(it) {
  if (!it || typeof it !== 'object') return null;
  const type = it.type || (it.kind === 'mc4' ? 'mc' : it.kind);
  const q = str(it.q ?? it.question), why = str(it.explain);
  const base = { type, q, why, ok: it.checked !== false && it.needsReview !== true };   // 확인하지 않은 문제는 학생에게 쓰지 않는다
  if (type === 'mc') {
    const choices = (it.choices || []).map(str);
    const answer = it.type ? Number(it.answer) : choices.indexOf(str(it.answer));
    return choices[answer] ? { ...base, choices, answer } : null;
  }
  if (type === 'ox') return it.answer === 'O' || it.answer === 'X' ? { ...base, choices: ['O', 'X'], answer: it.answer === 'O' ? 0 : 1 } : null;
  if (type === 'short') { const a = [it.answer].flat().map(str).filter(Boolean); return a.length ? { ...base, answer: a } : null; }
  if (type === 'pair') {
    const pairs = Array.isArray(it.pairs) ? it.pairs.map(p => ({ term: str(p?.term), meaning: str(p?.meaning) })) : [{ term: q, meaning: str(it.answer) }];
    return { ...base, pairs: pairs.filter(p => p.term && p.meaning) };
  }
  return null;
}
const readAll = quiz => (Array.isArray(quiz) ? quiz : quiz?.items || []).map(readItem).filter(it => it && it.ok);

// 같은 꾸러미는 언제나 같은 차례로 섞는다(여러 기기에서 같은 화면, 다시 열어도 같은 자리)
function seeded(seed) {
  let x = 2166136261;
  for (const c of String(seed)) x = Math.imul(x ^ c.codePointAt(0), 16777619) >>> 0;
  return () => { x = (Math.imul(x ^ (x >>> 15), 2246822507) + 0x9e3779b9) >>> 0; return x / 4294967296; };
}
export function shuffled(list, seed = Math.random()) {
  const a = [...list], rnd = seeded(seed);
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
const key = s => str(s).toLowerCase().replace(/\s+/g, '');
const isNum = s => /^-?\d{1,6}$/.test(str(s));
// 정답 하나와 틀린 보기 후보로 보기형 문제를 만든다. 틀린 보기가 하나도 없으면 null
function asChoice(question, right, others, why) {
  const seen = new Set([].concat(right).map(key)), wrong = [];
  const answer = [].concat(right)[0];
  for (const o of shuffled(others, question)) { if (wrong.length === 3) break; if (!seen.has(key(o))) { seen.add(key(o)); wrong.push(str(o)); } }
  if (!wrong.length) return null;
  const options = shuffled([answer, ...wrong], question + answer);
  return { question, options, answer: options.indexOf(answer), ...(why ? { why } : {}) };
}
// 게임에서 쓰는 모양. 짧은 답은 다른 짧은 답(숫자는 가까운 숫자)을, 낱말 짝은 다른 낱말을 틀린 보기로 쓴다. 만들 수 없으면 뺀다
export function toGameItems(quiz) {
  const items = readAll(quiz), out = [];
  const shorts = items.filter(i => i.type === 'short').map(i => i.answer[0]);
  const pairs = items.filter(i => i.type === 'pair').flatMap(i => i.pairs);
  for (const it of items) {
    if (it.type === 'ox') out.push({ question: it.q, options: ['O', 'X'], answer: it.answer, ...(it.why ? { why: it.why } : {}) });
    else if (it.type === 'mc') {
      if (it.choices.length >= 2 && it.choices.length <= 4) out.push({ question: it.q, options: it.choices, answer: it.answer, ...(it.why ? { why: it.why } : {}) });
      else out.push(asChoice(it.q, it.choices[it.answer], it.choices, it.why));   // 보기가 5, 6개면 정답을 넣어 4개로 줄인다
    } else if (it.type === 'short') {
      const a = it.answer[0], n = Number(a);
      out.push(asChoice(it.q, it.answer, isNum(a) ? [n + 1, n - 1, n + 2, n + 10].filter(x => n < 0 || x >= 0) : shorts.filter(s => !isNum(s)), it.why));
    } else if (it.type === 'pair') for (const p of it.pairs) {
      // 뜻이 같은 다른 낱말은 틀린 보기로 쓰지 않는다
      out.push(asChoice(`'${p.meaning}'에 맞는 낱말은?`, p.term, pairs.filter(x => key(x.meaning) !== key(p.meaning)).map(x => x.term), it.why));
    }
  }
  return out.filter(Boolean);
}
export const answerText = (it, ans = it?.answer) => it.type === 'mc' ? (it.choices?.[Number(ans)] ?? '') : [ans].flat()[0] ?? '';
export function toCards(quiz) {
  const items = readAll(quiz);
  const pairs = items.filter(i => i.type === 'pair').flatMap(i => i.pairs).map(p => ({ front: p.term, back: p.meaning }));
  if (pairs.length) return pairs;
  // 낱말 짝이 없는 꾸러미는 앞면에 문제, 뒷면에 정답을 둔다
  return items.map(i => ({ front: i.q, back: i.choices ? i.choices[i.answer] : i.answer[0], long: true }));
}

// ================= 남은 시간 =================
// 기기 시계가 틀린 교실이 많다. 문제가 바뀌는 순간을 직접 봤으면(fresh) 그때부터 세고, 중간에 들어왔을 때만 기기 시계를 쓴다.
// sure 가 false 면 시간이 다 된 것처럼 보여도 답을 막지 않는다(마감 판정은 서버가 한다).
export function makeClock({ startAt, endAt }, { fresh = false, now = Date.now(), tick = () => performance.now() } = {}) {
  const dur = Math.max(1, endAt - startAt), raw = endAt - now, t0 = tick();
  const trusted = raw > 0 && raw <= dur;
  const left0 = fresh ? (trusted && raw > dur - 3000 ? raw : dur) : Math.min(dur, Math.max(0, raw));
  return { dur, sure: fresh || trusted, left: () => Math.max(0, left0 - (tick() - t0)) };
}
// 남은 시간 막대와 숫자. 막대는 transform 만 움직인다
export function timerView(clock, { onZero } = {}) {
  const num = h('span', { class: 'zq-sec', role: 'timer', 'aria-live': 'off' });
  const bar = h('span', { class: 'zq-bar-fill' });
  bar.style.animationDuration = clock.dur + 'ms';
  bar.style.animationDelay = -(clock.dur - clock.left()) + 'ms';
  const el = h('div', { class: 'zq-timer' }, h('div', { class: 'zq-bar', 'aria-hidden': 'true' }, bar), num);
  let fired = false, last = -1;
  const tick = () => {
    const ms = clock.left(), s = Math.ceil(ms / 1000);
    if (s !== last) { last = s; num.textContent = `${s}초`; num.classList.toggle('is-hot', s <= 5); if (s <= 5 && s > 0) { num.classList.remove('zq-pop'); void num.offsetWidth; num.classList.add('zq-pop'); } }
    if (ms <= 0 && !fired) { fired = true; clearInterval(t); onZero?.(); }
  };
  const t = setInterval(tick, 200);
  tick();
  return { el, stop() { clearInterval(t); el.classList.add('is-stopped'); } };
}

// ================= 반응 =================
export const calm = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return true; } };
export const theme = (name, cls = '') => h('img', { class: 'zq-mate ' + cls, src: `/assets/theme/jjumi-${name}.svg`, alt: '', width: 120, height: 120, onerror: e => e.target.remove() });
export function burst(el, n = 18) {
  if (calm()) return;
  const box = h('div', { class: 'zq-burst', 'aria-hidden': 'true' });
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + Math.random() * .4, d = 90 + Math.random() * 130;
    box.append(h('i', { class: 'c' + (i % 4), style: `--x:${Math.round(Math.cos(a) * d)}px;--y:${Math.round(Math.sin(a) * d * .8)}px;--r:${Math.round(Math.random() * 540 - 270)}deg;animation-delay:${Math.round(Math.random() * 90)}ms` }));
  }
  el.append(box);
  setTimeout(() => box.remove(), 1300);
}
const CHEER = ['맞았어요!', '정답이에요!', '딱 맞혔어요!', '훌륭해요!'];
const SOFT = ['아쉬워요', '괜찮아요, 다음 문제가 있어요', '거의 다 왔어요'];
export const cheer = (ok, n = 0) => (ok ? CHEER : SOFT)[Math.abs(n) % (ok ? CHEER : SOFT).length];
export const sizeOf = q => q.length > 60 ? ' is-long' : q.length <= 24 ? ' is-short' : '';
// 꾸러미 크기: 낱말 꾸러미는 문제 수가 아니라 낱말 수로
export const countText = items => items.length && items.every(i => i.type === 'pair') ? `낱말 ${items.reduce((n, i) => n + (i.pairs?.length || 1), 0)}개` : `${items.length}문제`;
export const retap = (el, cls) => { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); };
// 보기 한 칸에 붙는 번호
export const badge = i => h('span', { class: 'zq-no', 'aria-hidden': 'true' }, i + 1);
export function focusTo(el) { if (!el) return; if (!el.matches('button, input, textarea')) el.setAttribute('tabindex', '-1'); try { el.focus({ preventScroll: true }); } catch { /* 무시 */ } }

// ================= 낱말 카드 =================
const ROUND = 5;   // 짝 맞추기 한 판의 짝 수(휴대폰 한 화면)
export function mountWordCards(el, { cards, kid = true, onDone } = {}) {
  const all = (cards || []).filter(c => c && c.front && c.back);
  const canMatch = all.length >= 2 && !all.some(c => c.long);
  const root = h('section', { class: 'zq zq-words' + (kid ? ' kid' : ' zq-host') });
  const body = h('div', { class: 'zq-words-body' });
  let order = [...all], at = 0, dead = false, unbind = null, timer = 0;

  const tabs = canMatch && h('div', { class: 'zq-seg', role: 'group', 'aria-label': '낱말 카드 놀이' });
  const tab = (name, fn) => { const b = h('button', { type: 'button', onclick: () => open(b, fn) }, name); if (tabs) tabs.append(b); return b; };
  function open(b, fn) {
    for (const x of tabs ? tabs.children : []) x.setAttribute('aria-pressed', String(x === b));
    unbind?.(); unbind = null; clearTimeout(timer); fn();
  }

  // ---- 뒤집기 ----
  function flip() {
    let turned = false;
    const front = h('span', { class: 'zq-face' }), back = h('span', { class: 'zq-face zq-face--back' });
    const inner = h('span', { class: 'zq-flip-in' }, front, back);
    const card = h('button', { type: 'button', class: 'zq-flip' }, inner);
    const where = h('span', { class: 'zq-where' });
    const hint = h('p', { class: 'zq-hint' }, '카드를 누르면 뒤집혀요');
    const prev = h('button', { type: 'button', class: 'btn-plain zq-big' }, '이전'), next = h('button', { type: 'button', class: 'btn-primary zq-big' }, '다음');
    const mix = h('button', { type: 'button', class: 'btn-plain zq-big' }, '섞기');
    const paint = dir => {
      const c = order[at]; turned = false;
      inner.classList.add('is-instant'); card.classList.remove('is-turned');
      front.textContent = c.front; back.textContent = c.back;
      for (const f of [front, back]) f.classList.toggle('is-long', f.textContent.length > 24);
      card.setAttribute('aria-label', `앞면: ${c.front}. 누르면 뜻이 보여요`);
      where.textContent = `${at + 1} / ${order.length}`;
      prev.disabled = at === 0; next.textContent = at === order.length - 1 ? '처음부터' : '다음';
      void inner.offsetWidth; inner.classList.remove('is-instant');
      if (dir) { card.style.setProperty('--from', dir > 0 ? '60px' : '-60px'); retap(card, 'zq-slide'); }
    };
    const turn = () => {
      turned = !turned; card.classList.toggle('is-turned', turned);
      const c = order[at]; card.setAttribute('aria-label', turned ? `뒷면: ${c.back}. 누르면 앞면이 보여요` : `앞면: ${c.front}. 누르면 뜻이 보여요`);
    };
    const go = d => { if (d > 0 && at === order.length - 1) { at = 0; paint(1); } else if (at + d >= 0) { at += d; paint(d); } };
    // 손가락으로 밀기: 밀었으면 뒤집기로 보지 않는다
    let x0 = null, swiped = false;
    card.addEventListener('pointerdown', e => { x0 = e.clientX; swiped = false; });
    card.addEventListener('pointerup', e => { if (x0 !== null && Math.abs(e.clientX - x0) > 50) { swiped = true; go(e.clientX < x0 ? 1 : -1); } x0 = null; });
    card.addEventListener('pointercancel', () => { x0 = null; });
    card.addEventListener('click', () => { if (swiped) { swiped = false; return; } turn(); });
    prev.addEventListener('click', () => go(-1)); next.addEventListener('click', () => go(1));
    mix.addEventListener('click', () => { order = shuffled(order); at = 0; paint(1); });
    const onKey = e => { if (e.key === 'ArrowRight') go(1); else if (e.key === 'ArrowLeft') go(-1); else return; e.preventDefault(); };
    root.addEventListener('keydown', onKey); unbind = () => root.removeEventListener('keydown', onKey);
    body.replaceChildren(h('div', { class: 'zq-stage' }, where, card, hint), h('div', { class: 'zq-foot' }, prev, mix, next));
    paint(0); focusTo(card);
  }

  // ---- 짝 맞추기 ----
  function match() {
    const deck = shuffled(all); let round = 0, tries = 0;
    const deal = () => {
      const set = deck.slice(round * ROUND, round * ROUND + ROUND);
      if (set.length === 1 && deck.length > 1) set.push(deck[0]);   // 마지막 판에 하나만 남으면 하나를 더한다
      let pick = null, left = set.length;
      const btn = (text, id, side) => h('button', { type: 'button', class: 'zq-tile', 'data-id': id, 'data-side': side, 'aria-pressed': 'false', onclick: e => choose(e.currentTarget) }, h('span', {}, text));
      const colA = h('div', { class: 'zq-col', role: 'group', 'aria-label': '낱말' }, shuffled(set).map(c => btn(c.front, all.indexOf(c), 'a')));
      const colB = h('div', { class: 'zq-col', role: 'group', 'aria-label': '뜻' }, shuffled(set).map(c => btn(c.back, all.indexOf(c), 'b')));
      const say = h('p', { class: 'zq-hint', role: 'status' }, '낱말과 뜻을 하나씩 눌러 짝을 맞춰요');
      const set1 = (b, on) => b.setAttribute('aria-pressed', String(on));
      function choose(b) {
        if (b.getAttribute('aria-disabled') === 'true') return;
        if (!pick || pick.dataset.side === b.dataset.side) { const same = pick === b; if (pick) set1(pick, false); pick = same ? null : b; if (pick) set1(pick, true); return; }
        const a = pick; pick = null; tries++; set1(a, false);
        const A = all[a.dataset.id], B = all[b.dataset.id];
        // 뜻이나 낱말이 똑같은 카드가 둘이면 어느 쪽과 맞춰도 맞다
        if (a.dataset.id === b.dataset.id || A.back === B.back || A.front === B.front) {
          for (const x of [a, b]) { x.classList.add('is-matched'); x.setAttribute('aria-disabled', 'true'); retap(x, 'zq-pop'); }
          left--; say.textContent = left ? '맞았어요!' : '모두 맞췄어요!';
          if (!left) timer = setTimeout(end, calm() ? 300 : 900);
          if (!left) burst(body);
        } else { say.textContent = '다시 찾아봐요'; for (const x of [a, b]) retap(x, 'zq-shake'); }
      }
      const rounds = Math.ceil(deck.length / ROUND);
      body.replaceChildren(h('div', { class: 'zq-stage' }, rounds > 1 && h('span', { class: 'zq-where' }, `${round + 1} / ${rounds}판`), h('div', { class: 'zq-match' }, colA, colB), say));
      retap(body, 'zq-in'); focusTo(colA.firstChild);
    };
    const end = () => {
      if (dead) return;
      round++;
      if (round * ROUND < deck.length) return deal();
      const again = h('button', { type: 'button', class: 'btn-primary zq-big', onclick: match }, '다시 하기');
      body.replaceChildren(h('div', { class: 'zq-stage zq-end' }, theme('done'), h('h2', { class: 'zq-huge' }, '다 맞췄어요!'), h('p', {}, `${all.length}쌍을 ${tries}번 만에 맞췄어요.`)), h('div', { class: 'zq-foot' }, again));
      focusTo(again); onDone?.({ tries, pairs: all.length });
    };
    deal();
  }

  if (tabs) root.append(h('div', { class: 'zq-head' }, tabs));
  root.append(body); el.replaceChildren(root);
  if (!all.length) body.append(h('p', { class: 'zq-hint' }, '카드로 볼 낱말이 없어요.'));
  else { const first = tab('카드 뒤집기', flip); if (canMatch) tab('짝 맞추기', match); open(first, flip); }
  return { destroy() { dead = true; clearTimeout(timer); unbind?.(); root.remove(); } };
}
