// 학생 퀴즈 화면.
//   mountQuizPlay(el, { lid, rid, sid, no, run, api }) → { destroy() }
//   run {qid, runId, mode:'live'|'self'}. 실시간은 run 이 없어도 된다(수업의 실시간 문서를 따라간다).
//   run {mode:'cards', cards|pairs} 이면 낱말 카드.
// 실시간: 보기를 한 번 누르면 바로 낸다. 마감 전에는 냈는지만, 마감 뒤에 정답과 풀이(서버 규칙 그대로).
// 각자 풀기: 고르고 '내기'. 낼 때마다 정오만, 정답과 풀이는 마감 뒤. 다시 들어오면 안 푼 문제부터.
// 끝나면 자기 결과만 본다: 맞은 수, 틀린 문제와 풀이, 다시 풀어 보기(기기 안에서만 채점, 서버로 보내지 않음).
// 답에는 문제마다 요청 식별자를 붙여 탭에 적어 둔다. 무선망이 끊겨 다시 보내도 처음 낸 답 하나로 남는다.
import { h, errText, kstText } from './ui.js';
import { sizeOf, makeClock, timerView, burst, cheer, theme, badge, retap, focusTo, answerText, mountWordCards } from './quiz-cards.js';

const newReq = () => { const a = new Uint8Array(9); crypto.getRandomValues(a); return 'a' + [...a].map(b => b.toString(16).padStart(2, '0')).join(''); };
const norm = s => String(s ?? '').normalize('NFC').toLowerCase().replace(/\s+/g, '');   // 조합이 풀린 한글도 같은 글로
export const isRight = (item, answer, mine) => mine == null ? false : item.type === 'short' ? [answer].flat().some(a => norm(a) === norm(mine)) : String(answer) === String(mine);
// 안 푼 문제 가운데 다음 것(지금 문제 뒤부터 한 바퀴). 없으면 -1
export function nextOpen(count, answered, from = -1) {
  for (let k = 1; k <= count; k++) { const i = (from + k + count) % count; if (!answered[i]) return i; }
  return -1;
}
// 마감 확인 예약: 남은 시간 뒤(0.8초 여유). 기기 시계로 이미 지났으면 0(바로 서버에 묻는다), 너무 멀면 -1(예약 안 함)
export const closeWait = (closeAt, nowMs) => { const ms = Number(closeAt) - nowMs; return ms <= 0 ? 0 : ms < 2e9 ? ms + 800 : -1; };
// 마감 확인이 실패한 뒤 다시 묻는 간격. 서버가 아직 마감 전이라며 남은 시간(left)을 주면 그 뒤에 묻는다(R4-15)
export const syncAgain = e => { const left = Number(e?.extra?.left); return e?.code === 'run_open' && left > 0 ? Math.min(left + 800, 2e9) : 4000; };
export const choicesOf = item => item.type === 'mc' ? item.choices.map((c, i) => ({ v: String(i), text: c })) : item.type === 'ox' ? [{ v: 'O', text: 'O' }, { v: 'X', text: 'X' }] : [];

export function mountQuizPlay(el, { lid, rid, sid, no, run, api }) {
  if (run?.mode === 'cards') return mountWordCards(el, { cards: run.cards || (run.pairs || []).map(p => ({ front: p.term, back: p.meaning })), kid: true });

  const root = h('section', { class: 'zq zq-play kid', 'aria-label': '퀴즈' });
  el.replaceChildren(root);
  let dead = false, timer = null, clean = [], timers = new Set(), ids = run?.runId ? { qid: run.qid, runId: run.runId } : null;
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (!dead) fn(); }, ms); timers.add(t); return t; };
  const watch = (path, fn, denied) => { let off = null, stop = false; api.watchDoc(path, d => { if (!dead && !stop) fn(d); }, () => { if (!dead && !stop) denied?.(); }).then(f => { if (dead || stop) f?.(); else off = f; }).catch(() => { if (!dead && !stop) denied?.(); }); const end = () => { stop = true; try { off?.(); } catch { /* 무시 */ } }; clean.push(end); return end; };
  const base = i => `/rooms/${encodeURIComponent(rid)}/quizzes/${encodeURIComponent(i.qid)}/runs/${encodeURIComponent(i.runId)}`;
  const docBase = i => `class_rooms/${rid}/quizzes/${i.qid}/runs/${i.runId}`;

  // ---- 낸 답을 탭에 적어 두기(새로 고침, 무선망 끊김) ----
  const slot = (i, idx) => `zq:${sid || no}:${i.runId}:${idx}`;
  const memo = {};
  const load = k => { if (memo[k]) return memo[k]; try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch { return null; } };
  const save = (k, v) => { memo[k] = v; try { sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* 무시 */ } };

  // 답 보내기. 끊기면 같은 식별자로 몇 번 더 보낸다. → {ok, correct?} | {first:true} 이미 다른 답 | {closed} | {error}
  async function send(i, idx, ans) {
    const k = slot(i, idx), old = load(k);
    const rec = old && old.a === ans ? old : { r: newReq(), a: ans };
    save(k, rec);
    for (let n = 0; ; n++) {
      try {
        const r = await api.studentCall('POST', base(i) + '/answer', { idx, answer: ans, reqId: rec.r });
        save(k, { ...rec, sent: true }); return { ok: true, correct: r.correct };
      } catch (e) {
        if (e.code === 'already_answered') { save(k, { r: rec.r, a: old?.sent ? old.a : null, sent: true }); return { first: true, a: old?.sent ? old.a : null }; }
        if (['closed', 'not_current'].includes(e.code)) return { closed: true };
        const again = e.status === 0 || e.status === 429 || (e.status >= 500 && !['quiz_key_lost', 'ballot_lost'].includes(e.code));
        if (!again || n >= 4 || dead) return { error: errText(e) };
        await new Promise(r => setTimeout(r, (e.extra?.retryAfter ? e.extra.retryAfter * 1000 : 500 * (n + 1)) + Math.random() * 400));
      }
    }
  }

  // ---- 문제 한 장 ----
  let view = null, onKey = null;
  const setFoot = (...n) => view?.foot.replaceChildren(...n);
  function question({ item, idx, total, clock, twoStep, onAnswer, onZero }) {
    timer?.stop(); timer = null;
    const opts = choicesOf(item), tiles = new Map();
    let locked = false, picked = null;
    const q = h('h2', { class: 'zq-q' + sizeOf(item.q) }, item.q);
    const say = h('div', { class: 'zq-say', role: 'status' }), foot = h('div', { class: 'zq-foot' });
    const ansBox = opts.length
      ? h('div', { class: 'zq-choices' + (item.type === 'ox' ? ' zq-choices--ox' : '') + (opts.length === 3 ? ' is-odd' : '') }, opts.map((o, i) => {
        const b = h('button', { type: 'button', class: 'zq-choice', 'aria-pressed': 'false', onclick: () => pick(o.v) }, item.type === 'mc' && badge(i), h('span', { class: 'zq-choice-text' }, o.text), h('span', { class: 'zq-tags' }));
        if (item.type === 'ox') b.setAttribute('aria-label', o.v === 'O' ? 'O, 맞아요' : 'X, 아니에요');
        tiles.set(o.v, b); return b;
      })) : null;
    const input = !opts.length && h('input', { type: 'text', class: 'zq-short', maxlength: 30, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': '답', placeholder: '답을 적어요', enterkeyhint: 'send' });
    const sendBtn = h('button', { type: 'submit', class: 'btn-primary zq-big', disabled: true }, '내기');
    const form = h('form', { class: 'zq-answer' }, ansBox, input);
    const submit = () => { const v = input ? input.value.trim() : picked; if (locked || !v) return; onAnswer(v); };
    form.addEventListener('submit', e => { e.preventDefault(); submit(); });
    sendBtn.addEventListener('click', e => { e.preventDefault(); submit(); });
    input && input.addEventListener('input', () => { sendBtn.disabled = locked || !input.value.trim(); });
    const mark = v => { picked = v; for (const [k, b] of tiles) b.setAttribute('aria-pressed', String(k === v)); if (input && v != null) input.value = v; };
    function pick(v) {
      if (locked) return;
      mark(v);
      if (twoStep) sendBtn.disabled = false; else onAnswer(v);
    }
    const head = h('div', { class: 'zq-head' }, h('span', { class: 'zq-where' }, `${idx + 1} / ${total}`));
    if (clock) { timer = timerView(clock, { onZero }); head.append(timer.el); } else head.append(h('div', { class: 'zq-bar', 'aria-hidden': 'true' }, h('span', { class: 'zq-bar-step', style: `transform:scaleX(${(idx + 1) / total})` })));
    const card = h('div', { class: 'zq-card' }, q, form, say);
    root.replaceChildren(head, card, foot);
    retap(card, 'zq-in'); root.scrollTo?.(0, 0);
    view = { q, say, foot, card, sendBtn, tiles, input, mark, unlock() { locked = false; root.classList.remove('is-locked'); if (input) { input.readOnly = false; sendBtn.disabled = !input.value.trim(); } },
      lock() { locked = true; root.classList.add('is-locked'); sendBtn.disabled = true; if (input) input.readOnly = true; },
      // 정답이 공개된 뒤: 보기 칸에 정답과 내 답을 글로 붙인다
      reveal(answer, mine) {
        view.lock(); if (mine != null) mark(String(mine));
        root.classList.add('is-revealed');
        for (const [k, b] of tiles) {
          const right = k === String(answer), me = k === String(mine);
          b.classList.toggle('is-right', right); b.classList.toggle('is-off', !right);
          b.querySelector('.zq-tags').replaceChildren(...[right && h('b', {}, '✓ 정답'), me && h('b', { class: 'is-mine' }, '내 답')].filter(Boolean));
        }
      } };
    root.classList.remove('is-locked', 'is-revealed');
    if (twoStep || input) setFoot(sendBtn);
    onKey = e => {
      if (e.target.matches('input, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
      const o = item.type === 'mc' ? opts[Number(e.key) - 1] : opts.find(x => x.v === String(e.key).toUpperCase());
      if (o) { e.preventDefault(); pick(o.v); }
    };
    focusTo(input && matchMedia('(pointer: fine)').matches ? input : q);
    return view;
  }
  const keys = e => { if (onKey && root.isConnected) onKey(e); };
  document.addEventListener('keydown', keys);
  const react = (cls, title, ...more) => { view.say.className = 'zq-say is-on ' + cls; view.say.replaceChildren(...[cls === 'is-good' && theme('done'), h('strong', {}, title), ...more].filter(Boolean)); retap(view.say, 'zq-rise'); };

  function message(title, text, mate = 'wait', ...actions) {
    timer?.stop(); timer = null; view = null; onKey = null; root.classList.remove('is-locked', 'is-revealed');
    const t = h('h2', { class: 'zq-huge' }, title);
    root.replaceChildren(h('div', { class: 'zq-stage zq-end' }, mate && theme(mate), t, text && h('p', {}, text), ...actions.filter(Boolean)));
    retap(root.firstChild, 'zq-in'); focusTo(t);
  }

  // ================= 다시 풀어 보기: 정답이 공개된 문제만, 맞힐 때까지 =================
  // list: [{item, answer, explain}]
  function practice(list, done) {
    const queue = [...list]; let n = 0;
    const step = () => {
      if (!queue.length) { message('모두 맞혔어요!', '틀렸던 문제를 다 알게 됐어요.', 'done', h('button', { type: 'button', class: 'btn-primary zq-big', onclick: done }, '내 결과 보기')); burst(root.firstChild, 24); return; }
      const p = queue.shift();
      question({ item: p.item, idx: list.length - queue.length - 1, total: list.length, twoStep: true, onAnswer: v => {
        const ok = isRight(p.item, p.answer, v); n++;
        view.reveal(p.answer, v);
        react(ok ? 'is-good' : 'is-soft', cheer(ok, n), !ok && p.item.type === 'short' && h('span', {}, '정답: ', h('b', {}, answerText(p.item, p.answer))), p.explain && h('span', { class: 'zq-why' }, p.explain));
        if (ok) burst(view.say); else queue.push(p);
        const b = h('button', { type: 'button', class: 'btn-primary zq-big', onclick: step }, queue.length ? '다음 문제' : '다 풀었어요');
        setFoot(b); focusTo(b);
      } });
    };
    step();
  }
  const again = (list, done) => list.length ? h('button', { type: 'button', class: 'btn-primary zq-big', onclick: () => practice(list, done) }, '틀린 문제 다시 풀어 보기') : null;
  // 결과 한 줄: rows [{i, item, answer, explain, mine, state:'ok'|'no'|'none'|'out'}]
  const STATE = { ok: '✓ 맞았어요', no: '다시 볼 문제', none: '안 풀었어요', out: '점수에서 뺀 문제' };
  const resultList = rows => h('ol', { class: 'zq-review' }, rows.map(r => h('li', { class: r.state === 'ok' ? 'is-good' : r.state === 'out' ? 'is-off' : '' },
    h('p', { class: 'zq-review-top' }, h('b', {}, `${r.i + 1}번`), h('span', { class: 'zq-chip' }, STATE[r.state])),
    h('p', { class: 'zq-review-q' }, r.item.q), h('p', {}, '정답: ', h('b', {}, answerText(r.item, r.answer))),
    r.state === 'no' && r.mine != null && h('p', {}, `내 답: ${answerText(r.item, r.mine)}`), r.explain && h('p', { class: 'zq-why' }, r.explain))));

  // ================= 다 같이 실시간 =================
  function live() {
    let cur = '', stage = '', seen = false, mine = null, my = null, offMine = null, streak = 0, last = null, skip = new Set(), busy = false, past = {};   // past: 정답까지 본 문제(끝난 뒤 다시 보기와 다시 풀기)
    const wait = () => { if (stage !== 'wait') { stage = 'wait'; cur = ''; message('곧 시작해요', '선생님 화면을 봐 주세요.'); } };
    wait();
    const followMine = i => { if (offMine?.id === i.runId) return; offMine?.(); offMine = watch(`${docBase(i)}/students/${sid}`, d => { my = d; if (stage === 'done') points(); if (stage === 'end' && !root.querySelector('.zq-answer')) finish(); }); offMine.id = i.runId; };
    function ask(d, fresh) {
      const i = { qid: d.qid, runId: d.runId }; ids = i; last = d; busy = false;
      stage = 'ask'; mine = null;
      const clock = makeClock(d, { fresh });
      question({ item: d.item, idx: d.idx, total: d.total, clock,
        onZero: () => { if (stage === 'ask' && clock.sure && !busy) { view.lock(); react('is-wait', '시간이 다 됐어요', h('span', {}, '정답을 기다려요.')); } },
        onAnswer: v => answer(i, d.idx, v) });
      const old = load(slot(i, d.idx));
      if (old?.sent) { mine = old.a; sentView(); } else if (old && clock.left() > 0) answer(i, d.idx, old.a);   // 보내다 끊긴 답은 다시 보낸다
    }
    function sentView() { stage = 'sent'; view.lock(); if (mine != null) view.mark(mine); setFoot(); react('is-wait', '냈어요!', h('span', {}, mine == null ? '처음 낸 답으로 받았어요.' : '정답은 곧 나와요.')); }
    async function answer(i, idx, v) {
      if (busy || stage !== 'ask') return;
      busy = true; const at = cur; mine = v; view.mark(v); view.lock(); setFoot(); react('is-wait', '보내는 중…');
      const r = await send(i, idx, v);
      busy = false;
      if (dead || cur !== at || stage !== 'ask') return;   // 그사이 마감되거나 다음 문제로 넘어감
      if (r.ok) return sentView();
      if (r.first) { mine = r.a; return sentView(); }
      mine = null;
      if (r.closed) return react('is-wait', '마감됐어요', h('span', {}, '정답을 기다려요.'));
      view.unlock(); react('is-soft', '아직 못 냈어요', h('span', {}, r.error)); setFoot(view.input ? view.sendBtn : h('button', { type: 'button', class: 'btn-primary zq-big', onclick: () => answer(i, idx, v) }, '다시 보내기'));
    }
    function done(d) {
      stage = 'done'; timer?.stop(); onKey = null;
      if (mine == null) mine = load(slot(ids, d.idx))?.sent ? load(slot(ids, d.idx)).a : null;
      setFoot();
      if (d.voided) { skip.add(d.idx); view.lock(); return react('is-soft', '이 문제는 빼고 할게요', h('span', {}, '점수에 들어가지 않아요.')); }
      past[d.idx] = { item: d.item, answer: d.answer, explain: d.explain, mine }; save(`zq:${sid || no}:${d.runId}:past`, past);
      view.reveal(d.answer, mine);
      const ok = isRight(d.item, d.answer, mine) || my?.live?.[d.idx]?.ok === true;
      streak = ok ? streak + 1 : 0;
      const right = d.item.type === 'short' && h('span', {}, '정답: ', h('b', {}, answerText(d.item, d.answer)));
      react(ok ? 'is-good' : 'is-soft', ok ? cheer(true, d.idx) : mine == null && !my?.live?.[d.idx] ? '답을 내지 못했어요' : cheer(false, d.idx),
        ok && streak >= 2 && h('span', { class: 'zq-streak' }, `${streak}문제 이어서 맞혔어요`), right, d.explain && h('span', { class: 'zq-why' }, d.explain), h('span', { class: 'zq-pts' }));
      points(); if (ok) burst(view.say);
    }
    function points() {
      const p = my?.live?.[last?.idx], box = view?.say.querySelector('.zq-pts');
      if (box && p?.ok && !skip.has(last.idx)) box.textContent = `+${p.pts}점`;
    }
    function finish() {
      const got = my?.live || {}, n = last ? last.total - skip.size : 0;
      const good = Object.entries(got).filter(([k, v]) => v.ok && !skip.has(Number(k))).length;
      const first = stage !== 'end' && stage !== 'again'; stage = 'end'; onKey = null;
      if (!Object.keys(past).length) past = load(`zq:${sid || no}:${ids.runId}:past`) || {};
      const miss = Object.entries(past).map(([k, p]) => ({ ...p, i: Number(k) })).filter(p => !skip.has(p.i) && !(got[p.i]?.ok || isRight(p.item, p.answer, p.mine)));
      message('퀴즈가 끝났어요', '', 'done', h('p', { class: 'zq-score' }, h('b', {}, good), ` / ${n}`), h('p', {}, good === n && n ? '모두 맞혔어요!' : good ? `${good}문제를 맞혔어요. 잘했어요!` : '끝까지 함께했어요. 잘했어요!'), again(miss, finish));
      if (miss.length) root.append(resultList(miss.map(p => ({ ...p, state: p.mine == null ? 'none' : 'no' }))));
      if (first && good) burst(root.firstChild, 26);
    }
    watch(`class_lessons/${lid}/quiz/live`, d => {
      const first = !seen; seen = true;
      if (!d || !d.item || (ids && run?.runId && d.runId !== run.runId)) return wait();
      if (first && d.finished && !run?.runId) return wait();   // 지난 퀴즈가 남아 있을 뿐
      const k = `${d.runId}:${d.idx}`, i = { qid: d.qid, runId: d.runId };
      if (last && last.runId !== d.runId) { skip = new Set(); streak = 0; my = null; past = {}; }
      for (const x of d.voidedIdx || []) skip.add(x);
      followMine(i);
      if (d.finished) {
        last = d; ids = i;
        if (stage === 'end') return;
        const off = watch(docBase(i), r => { for (const x of r?.voided || []) skip.add(x); finish(); off(); }, finish);
        return;
      }
      if (k !== cur) { cur = k; ask(d, !first); if (d.done) done(d); return; }
      last = d;
      if (d.done && stage !== 'done') done(d);
      else if (d.done && (d.voidedIdx || []).includes(d.idx) && !view.say.dataset.void) { view.say.dataset.void = '1'; view.say.append(h('span', {}, '이 문제는 점수에서 빠졌어요.')); view.say.querySelector('.zq-pts')?.replaceChildren(); }
    }, () => message('연결이 잠깐 끊겼어요', '선생님 화면을 봐 주세요.', 'oops'));
  }

  // ================= 각자 풀기 =================
  function self() {
    let r = null, my = null, gotMy = false, cur = -1, shown = '', busy = false, sync = 0;
    const local = {};   // 방금 낸 답(문서가 따라오기 전)
    const answered = () => ({ ...local, ...(my?.answers || {}) });
    message('문제를 가져오고 있어요', '');
    const skip = i => (r.voided || []).includes(i);
    const draw = () => {
      if (!r || !gotMy) return;
      if (r.status === 'halted') return once('halted', () => message('이 퀴즈는 잠깐 멈췄어요', '선생님이 다시 내 주실 거예요.', 'oops'));
      if (my?.reveal) return once('review', review);   // 한 번만 그린다: 다시 풀어 보는 중에 문서가 바뀌어도 그대로 둔다
      // 마감은 서버가 정한다. 기기 시계가 빠른 학생이 열자마자 '마감됐어요'에 갇히지 않게(R4-3). 시각은 arm 이 서버에 물을 때만 쓴다
      if (r.status === 'closed') { askSync(); if (r.status === 'closed' || shown === '' ) return once('closing', () => message('마감됐어요', '정답을 가져오고 있어요.')); return; }
      if (shown === 'q') return;   // 풀던 문제는 문서가 바뀌어도 그대로 둔다
      const i = nextOpen(r.count, answered(), -1);
      if (i < 0) return once('all', allDone);
      open(i);
    };
    const once = (k, fn) => { if (shown !== k) { shown = k; fn(); } };
    function open(i) {
      shown = 'q'; cur = i; busy = false;
      const item = r.items[i];
      question({ item, idx: i, total: r.count, twoStep: true, onAnswer: v => answer(i, v) });
      const rest = nextOpen(r.count, { ...answered(), [i]: 1 }, i);
      if (rest >= 0) setFoot(h('button', { type: 'button', class: 'btn-plain zq-big', onclick: () => { if (!busy) open(rest); } }, '나중에 풀기'), view.sendBtn);
      const old = load(slot(ids, i));
      if (old && !old.sent && old.a) { view.mark(old.a); view.sendBtn.disabled = false; }   // 보내다 끊긴 답: 골라 둔 채로 보여 준다
    }
    const nextBtn = () => {
      const n = nextOpen(r.count, answered(), cur);
      const b = h('button', { type: 'button', class: 'btn-primary zq-big', onclick: () => { if (n >= 0) open(n); else { shown = ''; draw(); } } }, n >= 0 ? '다음 문제' : '다 풀었어요');
      setFoot(b); focusTo(b);
    };
    async function answer(i, v) {
      if (busy) return;
      busy = true; view.mark(v); view.lock(); react('is-wait', '보내는 중…');
      const res = await send(ids, i, v);
      if (dead || shown !== 'q' || cur !== i) return;
      busy = false;
      if (res.ok) {
        local[i] = { a: v, ok: res.correct };
        const tile = view.tiles.get(v); if (tile && res.correct) tile.classList.add('is-right');
        const n = Object.entries(answered()).filter(([, x]) => x.ok).length;
        react(res.correct ? 'is-good' : 'is-soft', cheer(res.correct, i), h('span', {}, res.correct ? `지금까지 ${n}문제 맞혔어요.` : '정답과 풀이는 마감 뒤에 알려 줘요.'));
        if (res.correct) burst(view.say);
        return nextBtn();
      }
      if (res.first) { local[i] = local[i] || { a: res.a, ok: !!my?.answers?.[i]?.ok }; react('is-soft', '이미 낸 문제예요', h('span', {}, '처음 낸 답으로 받았어요.')); return nextBtn(); }
      if (res.closed) { shown = ''; r = { ...r, status: 'closed' }; return draw(); }
      view.unlock(); view.sendBtn.disabled = false; react('is-soft', '아직 못 냈어요', h('span', {}, res.error));
    }
    const tally = () => { const a = answered(), n = r.count - (r.voided || []).length; return { n, good: Object.entries(a).filter(([k, v]) => v.ok && !skip(Number(k))).length }; };
    function allDone() {
      const t = tally();
      message('다 풀었어요!', '', 'done', h('p', { class: 'zq-score' }, h('b', {}, t.good), ` / ${t.n}`), h('p', {}, `${t.good}문제를 맞혔어요.`), h('p', { class: 'zq-hint' }, `정답과 풀이는 ${kstText(r.closeAt)}에 볼 수 있어요.`));
      burst(root.firstChild, 26);
    }
    function review() {
      const t = tally(), a = answered();
      const rows = r.items.map((item, i) => ({ i, item, answer: my.reveal[i]?.answer, explain: my.reveal[i]?.explain, mine: a[i]?.a ?? null, state: skip(i) ? 'out' : !a[i] ? 'none' : a[i].ok ? 'ok' : 'no' }));
      message('내 결과', '', '', h('p', { class: 'zq-score' }, h('b', {}, t.good), ` / ${t.n}`), again(rows.filter(x => x.state === 'no' || x.state === 'none'), review));
      const order = { no: 0, none: 1, ok: 2, out: 3 };   // 다시 볼 문제부터
      root.append(resultList(rows.sort((x, y) => order[x.state] - order[y.state] || x.i - y.i)));
    }
    // 마감 시각이 지났으면 정답 공개를 서버에 부탁한다. 반 전체가 한꺼번에 부르지 않게 흩뜨린다
    function askSync() {
      if (sync >= 6 || askSync.on) return;
      askSync.on = true; sync++;
      later(async () => {
        let wait = 4000;
        try { await api.studentCall('POST', base(ids) + '/sync', {}); }
        catch (e) { wait = syncAgain(e); if (wait > 4000) sync = 0; }   // 아직 마감 전: 서버 시각으로 다시 예약(횟수는 처음부터)
        askSync.on = false; if (!my?.reveal) later(askSync, wait);
      }, 300 + Math.random() * 2500);
    }
    // 기기 시계로 마감이 이미 지났어도 서버에 묻는다(R4-15: 시계가 빠른 학생은 예약이 아예 없어 정답을 못 봤다)
    const arm = () => {
      arm.on = r.closeAt;
      const ms = closeWait(r.closeAt, Date.now());
      if (ms >= 0) later(() => { if (shown !== 'review' && !my?.reveal) { if (shown !== 'q') shown = ''; askSync(); } }, ms);
    };
    watch(docBase(ids), d => { if (!d) return once('none', () => message('퀴즈를 찾지 못했어요', '선생님께 알려 주세요.', 'oops')); r = d; if (arm.on !== d.closeAt) arm(); if (d.status === 'closed' && shown === 'q') shown = ''; draw(); }, () => message('퀴즈를 불러오지 못했어요', '선생님께 알려 주세요.', 'oops'));
    watch(`${docBase(ids)}/students/${sid}`, d => { my = d; gotMy = true; if (d?.reveal && shown !== 'review') shown = ''; draw(); }, () => { gotMy = true; draw(); });
  }

  if (run?.mode === 'self') self(); else live();
  return { destroy() { dead = true; timer?.stop(); document.removeEventListener('keydown', keys); for (const t of timers) clearTimeout(t); for (const f of clean) f(); clean = []; root.remove(); } };
}
