// 선생님 퀴즈 만들기와 고치기.
//   mountQuizMaker(el, { lid, rid, api, qid?, start?, onDone, onExit? }) → { destroy() }
//   start 'auto' 는 문서에서 만들기, 'new' 는 빈 카드로 바로 연다. onExit 가 있으면 목록 대신 그리로 돌아간다(quiz-course.js)
//   onDone({ qid, title, count }) : 저장했고 바로 낼 수 있는 꾸러미(목록에서 '풀기'를 눌러도 온다)
// 문제는 한 장씩 카드로 쓴다. Enter 는 다음 칸, 마지막 칸에서는 새 카드.
// AI 가 만든 문제는 '확인 필요'로 들어오고, 선생님이 근거 문장을 보고 확인해야 낼 수 있다(서버도 막는다).
//   한 화면에 문제와 근거를 모두 펴 놓고 '모두 확인'할 수 있다. 생활 이야기로 바꾼 문제(everyday)만은 하나씩 눌러야 한다.
// 낱말 짝은 서버가 회차로 내지 못하므로, 다른 문제와 섞어 쓰면 저장할 때 낱말 꾸러미로 따로 담는다.
import { h, toast, errText } from './ui.js';
import { extractFromFile, extractFromText, buildSourceText, summarize, pageImage, ocrPage } from './quiz-extract.js';
import { mountAgentChat, reviseItems } from './quiz-agent.js';
import { theme, countText, badge, retap, focusTo, toGameItems } from './quiz-cards.js';
export { toGameItems };

const TYPES = [['mc', '보기 고르기'], ['ox', 'O X'], ['short', '짧은 답'], ['pair', '낱말과 뜻']];
const MAX_ITEMS = 30, MAX_PAIRS = 10, TEXT_MIN = 40, TEXT_MAX = 20000;
const LEVELS = ['쉬움', '보통', '도전'];
const PAIR_Q = '낱말과 뜻';
const clean = s => String(s ?? '').trim();
let seq = 0;

// AI 기능이 켜졌는지: 빈 글로 물어보면 켜진 서버는 400(글을 확인하라)을, 꺼진 서버는 404 를 준다. 이때 AI 는 불리지 않는다. 한 번만 묻는다
const aiOff = e => e.status === 404 || ['not_found', 'ai_off', 'no_ai'].includes(e.code);
let aiKnown = null;
export async function aiReady(api, rid) {
  if (aiKnown === null) try { await api.quizGenerate(rid, '', 4, []); aiKnown = true; } catch (e) { if (e.status === 400) aiKnown = true; else if (aiOff(e)) aiKnown = false; }
  return aiKnown === true;
}

// ================= 카드 모양 바꾸기(화면 없이 시험한다) =================
export const blankCard = (type = 'mc') => ({ id: ++seq, type, q: '', choices: ['', '', '', ''], ans: null, ox: '', short: '', pairs: [{ term: '', meaning: '' }, { term: '', meaning: '' }], explain: '', evidence: '', level: '', everyday: false, checked: true });
// 서버 문제 또는 AI 문제 → 카드
export function toCard(it) {
  const c = blankCard(it.type || (it.kind === 'mc4' ? 'mc' : it.kind));
  Object.assign(c, { q: clean(it.q ?? it.question), explain: clean(it.explain), evidence: clean(it.evidence), level: LEVELS.includes(it.level) ? it.level : '', everyday: it.everyday === true, checked: it.type ? it.checked === true : false });
  if (c.type === 'mc') {
    const ch = (it.choices || []).map(clean);
    c.ans = it.type ? Number(it.answer) : ch.indexOf(clean(it.answer));
    if (!(c.ans >= 0)) c.ans = null;
    c.choices = [...ch, '', '', '', ''].slice(0, Math.max(4, ch.length));
  } else if (c.type === 'ox') c.ox = it.answer;
  else if (c.type === 'short') c.short = [it.answer].flat().filter(Boolean).join(', ');
  else if (c.type === 'pair') {
    c.pairs = Array.isArray(it.pairs) ? it.pairs.map(p => ({ term: clean(p.term), meaning: clean(p.meaning) })) : [{ term: c.q, meaning: clean(it.answer) }];
    if (!Array.isArray(it.pairs)) c.q = '';
  }
  return c;
}
export const isBlank = c => !clean(c.q) && !c.choices.some(clean) && !clean(c.short) && !c.ox && !c.pairs.some(p => clean(p.term) || clean(p.meaning));
// 빠진 것 하나: {at: 칸 이름, text} 또는 null
export function problemOf(c) {
  if (c.type === 'pair') {
    const half = c.pairs.findIndex(p => !clean(p.term) !== !clean(p.meaning));
    if (half >= 0) return { at: clean(c.pairs[half].term) ? `m${half}` : `t${half}`, text: '낱말과 뜻을 둘 다 적어 주세요' };
    return c.pairs.some(p => clean(p.term)) ? null : { at: 't0', text: '낱말을 적어 주세요' };
  }
  if (!clean(c.q)) return { at: 'q', text: '문제를 적어 주세요' };
  if (c.type === 'mc') {
    const full = c.choices.map(clean), used = full.filter(Boolean);
    if (used.length < 2) return { at: `c${full.findIndex(x => !x)}`, text: '보기를 두 개 이상 적어 주세요' };
    const dup = full.findIndex((x, i) => x && full.indexOf(x) !== i);
    if (dup >= 0) return { at: `c${dup}`, text: '똑같은 보기가 있어요' };
    if (c.ans === null || !full[c.ans]) return { at: 'a0', text: '정답을 눌러 주세요' };
  }
  if (c.type === 'ox' && !c.ox) return { at: 'o0', text: 'O와 X 가운데 정답을 눌러 주세요' };
  if (c.type === 'short' && !c.short.split(',').some(clean)) return { at: 's', text: '정답을 적어 주세요' };
  return null;
}
// 카드 → 서버 문제
export function toItem(c) {
  const base = { type: c.type, q: clean(c.q), explain: clean(c.explain), evidence: clean(c.evidence), ...(c.level ? { level: c.level } : {}), ...(c.everyday ? { everyday: true } : {}), checked: c.checked };
  if (c.type === 'mc') {
    const keep = c.choices.map((t, i) => [clean(t), i]).filter(([t]) => t);
    return { ...base, choices: keep.map(([t]) => t), answer: keep.findIndex(([, i]) => i === c.ans) };
  }
  if (c.type === 'ox') return { ...base, answer: c.ox };
  if (c.type === 'short') return { ...base, answer: c.short.split(',').map(clean).filter(Boolean) };
  const pairs = c.pairs.map(p => ({ term: clean(p.term), meaning: clean(p.meaning) })).filter(p => p.term && p.meaning);
  return pairs.length === 1 ? { ...base, q: pairs[0].term, answer: pairs[0].meaning } : { ...base, q: base.q || PAIR_Q, pairs };
}
// 카드 → 쭈미에게 보낼 모양(lib/quiz-gen.js 의 문제 모양)
export function toAgentItem(c) {
  const kind = c.type === 'mc' ? 'mc4' : c.type;
  return { kind, question: clean(c.q), level: c.level || '보통', choices: c.type === 'mc' ? c.choices.map(clean).filter(Boolean) : null,
    answer: c.type === 'mc' ? clean(c.choices[c.ans]) : c.type === 'ox' ? c.ox : c.type === 'short' ? clean(c.short.split(',')[0]) : '',
    pairs: c.type === 'pair' ? c.pairs.map(p => ({ term: clean(p.term), meaning: clean(p.meaning) })).filter(p => p.term) : null };
}
// 쭈미의 고치기 답을 카드에 반영한다(바꾸고, 빼고, 더한다). 바꾸거나 더한 카드는 다시 선생님 확인이 필요하다
// 모든 문제가 빠지는 답은 빼기를 하지 않는다(R4-08: 초안까지 빈 채로 덮어쓰지 않게)
export function applyRevise(cards, { remove = [], change = [], add = [] }) {
  const out = cards.slice();
  for (const { no, item } of change) if (out[no - 1]) out[no - 1] = toCard(item);
  const cut = [...new Set(remove)].filter(no => out[no - 1]);
  if (cut.length < out.length || add.length) for (const no of cut.sort((a, b) => b - a)) out.splice(no - 1, 1);
  return [...out, ...add.slice(0, Math.max(0, MAX_ITEMS - out.length)).map(toCard)];   // 빼기를 거절해도 30문제를 넘지 않게(R4 재확인)
}
// 고치기를 보낸 때의 문제 모양. 답이 왔을 때 이것이 달라졌으면(빼거나, 순서를 바꾸거나, 고침) 답을 쓰지 않는다(R4-13)
export const draftKey = cards => JSON.stringify(cards.map(c => [toAgentItem(c), c.explain, c.evidence]));
// 글자 읽기로 보낼 쪽: 선생님이 그림을 보고 고른 쪽 가운데 아직 읽지 않은 후보만, 한 번에 20쪽까지(R4-01)
export const OCR_MAX = 20;
export const ocrTargets = (pages, chosen) => pages.filter(p => p.ocrCandidate && !p.ocr && chosen.has(p.n)).slice(0, OCR_MAX);
// 선생님이 '학생 얼굴, 이름, 글씨가 없는 수업 자료'라고 확인한 그림이라는 표시(R4-02). 서버(lib/quiz-ocr.js)는 이 표시가 없으면 받지 않는다
export const markConfirmed = blob => new Blob([blob], { type: (String(blob.type || 'image/jpeg').split(';')[0] || 'image/jpeg') + ';class-confirmed=1' });
// 저장할 묶음: 낱말 짝과 다른 문제가 섞였으면 둘로 나눈다(서버는 낱말 짝이 든 꾸러미를 회차로 내지 않는다)
export function splitForSave(items) {
  const words = items.filter(i => i.type === 'pair'), rest = items.filter(i => i.type !== 'pair');
  return rest.length && words.length ? { main: rest, words } : { main: items, words: [] };
}
// 만든 문제가 고른 수보다 많으면 앞뒤를 고르게 뽑는다(쉬운 문제가 앞에 오므로 난이도 비율이 크게 달라지지 않는다)
export const pickCount = (items, n) => items.length <= n ? items : Array.from({ length: n }, (_, i) => items[Math.floor((i + .5) * items.length / n)]);
const todayTitle = () => new Date().toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' }) + ' 퀴즈';

export function mountQuizMaker(el, { lid, rid, api, qid = '', start = '', onDone, onExit }) {
  const root = h('section', { class: 'zq zq-make', 'aria-label': '퀴즈 만들기' });
  el.replaceChildren(root);
  let agent = null;   // 쭈미와 만들었으면 { text, grade }: 확인 화면에서 고쳐 달라고 할 수 있다
  let dead = false, offs = [], title = '', cards = [], at = 0, ui = null, ai = aiKnown, source = '', dirty = false, quizzes = null, failed = false, onList = null;
  const DRAFT = `zq_draft:${rid}`;   // 새로 고침에도 쓰던 문제가 남게(탭을 닫으면 사라진다)
  const keep = () => { dirty = true; try { sessionStorage.setItem(DRAFT, JSON.stringify({ qid, title, cards, source })); } catch { /* 무시 */ } };
  const dropDraft = () => { dirty = false; try { sessionStorage.removeItem(DRAFT); } catch { /* 무시 */ } };
  const readDraft = () => { try { const d = JSON.parse(sessionStorage.getItem(DRAFT) || 'null'); return d?.cards?.some(c => !isBlank(c)) ? d : null; } catch { return null; } };
  const btn = (text, fn, cls = 'btn-plain') => h('button', { type: 'button', class: cls + ' zq-big', onclick: fn }, text);
  const quizPath = `/rooms/${encodeURIComponent(rid)}/quizzes`;

  const aiBtns = new Set();
  const aiBtn = text => { const b = btn(text, importView, 'btn-ghost'); b.hidden = ai !== true; aiBtns.add(b); return b; };
  const setAi = on => { ai = aiKnown = on; for (const b of aiBtns) b.hidden = !on; };
  if (ai === null) aiReady(api, rid).then(setAi);

  // ================= 목록 =================
  function home() {
    qid = ''; source = ''; title = ''; cards = []; ui = null; dirty = false;
    const list = h('ul', { class: 'zq-list' }), t = h('h2', {}, '퀴즈'), draft = readDraft();
    root.replaceChildren(
      h('div', { class: 'zq-head' }, t, h('span', { class: 'spacer' }), aiBtn('문서에서 자동으로 만들기'), btn('새 퀴즈 만들기', () => { dropDraft(); edit({ cards: [blankCard()] }); }, 'btn-primary')),
      draft ? h('div', { class: 'zq-note zq-row' }, h('span', { class: 'zq-grow' }, `쓰던 퀴즈가 남아 있어요. ${draft.title || ''}`), btn('이어서 쓰기', () => { qid = draft.qid || ''; source = draft.source || ''; edit(draft); dirty = true; })) : '', list);
    onList = () => {
      if (failed) return list.replaceChildren(h('li', { class: 'zq-hint' }, '퀴즈 목록을 불러오지 못했어요. 새 퀴즈는 만들 수 있어요.'));
      if (!quizzes) return list.replaceChildren(h('li', { class: 'zq-hint' }, '불러오는 중…'));
      if (!quizzes.length) return list.replaceChildren(h('li', { class: 'zq-empty' }, theme('empty'), h('p', {}, '첫 퀴즈를 만들어 보세요.')));
      list.replaceChildren(...quizzes.map(z => {
        const items = z.items || [], left = items.filter(i => i.checked !== true).length;
        return h('li', { class: 'zq-list-row' }, h('div', { class: 'zq-grow' }, h('b', {}, z.title), h('p', { class: 'zq-hint' }, countText(items) + ' ', left > 0 && h('span', { class: 'zq-chip' }, `확인 필요 ${left}`))),
          btn(left ? '확인하기' : '고치기', () => openQuiz(z)), !left && btn('풀기', () => onDone?.({ qid: z.id, title: z.title, count: items.length }), 'btn-ghost'));
      }));
    };
    onList(); focusTo(t);
  }
  const exit = () => onExit ? onExit() : home();
  function openQuiz(z) {
    qid = z.id; source = z.source || ''; const d = { title: z.title, cards: (z.items || []).map(toCard) };
    if (d.cards.some(c => !c.checked)) { title = d.title; cards = d.cards; review(); } else edit(d);
    dirty = false;
  }

  // ================= 문제 확인: 만든 문제와 근거를 한 화면에 =================
  function review() {
    onList = null; at = 0;
    const name = h('input', { type: 'text', class: 'zq-title', maxlength: 60, placeholder: '퀴즈 이름', 'aria-label': '퀴즈 이름', value: title });
    name.addEventListener('input', () => { title = name.value; keep(); });
    const list = h('ol', { class: 'zq-checks' }), count = h('p', { class: 'zq-grow', role: 'status' }), all = btn('', confirmAll, 'btn-primary');
    ui = { review: true, save: all };
    const t = h('h2', { class: 'sr-only' }, '문제 확인');
    const fix = agent && h('input', { type: 'text', class: 'zq-in za-in', maxlength: 300, placeholder: '예: 3번을 더 쉽게, OX 문제 하나 더', 'aria-label': '쭈미에게 고쳐 달라고 하기' });
    // 고치기: 지금 문제 전부(선생님이 직접 쓴 문제 포함)가 나가므로 처음 한 번 확인받는다(R4-04).
    // 기다리는 동안은 문제를 빼거나 고치거나 저장하지 못하게 잠그고, 그래도 문제가 바뀌었으면 늦게 온 답은 버린다(R4-13).
    // 쭈미가 빼자고 한 문제는 적용 전에 확인받는다(R4-08)
    const told = new Set();   // 확인받고 보낸 문제들. 새로 생기거나 되돌린 문제가 있으면 다시 묻는다(R4 재확인)
    const keyOf = c => JSON.stringify(toAgentItem(c));
    let fixing = false;
    const fixBtn = agent && btn('쭈미에게 부탁', async () => {
      const want = fix.value.trim(); if (!want || fixing) return;
      if (cards.some(c => !told.has(keyOf(c))) && !window.confirm(`지금 문제 ${cards.length}개(직접 쓴 문제도 함께)와 부탁하는 말을 Upstage 로 보내 고쳐요. 문제에 학생 이름이나 연락처가 없나요?`)) return;
      for (const c of cards) told.add(keyOf(c));
      const sent = draftKey(cards);
      fixing = true; fixBtn.disabled = true; fixBtn.textContent = '고치는 중…'; draw();
      try {
        const r = await reviseItems(api, rid, { ...agent, items: cards.map(toAgentItem), want });
        if (dead) return;
        if (draftKey(cards) !== sent) toast('기다리는 동안 문제가 바뀌어 쭈미의 답은 쓰지 않았어요. 다시 부탁해 주세요.', undefined, { error: true });
        else {
          const gone = (r.remove || []).filter(no => cards[no - 1]);
          const use = gone.length && !window.confirm(`쭈미가 ${gone.join(', ')}번 문제를 빼자고 해요. 뺄까요?`) ? { ...r, remove: [] } : r;
          cards = applyRevise(cards, use); for (const c of cards) told.add(keyOf(c)); keep(); fix.value = ''; toast(r.say);
        }
      } catch (e) { if (!dead) toast(errText(e), undefined, { error: true }); }
      fixing = false; fixBtn.disabled = false; fixBtn.textContent = '쭈미에게 부탁';
      if (!dead && ui?.review) draw();
    });
    fix?.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); fixBtn.click(); } });
    const back = btn('뒤로', leaveEdit);
    root.replaceChildren(t, h('div', { class: 'zq-head' }, back, name),
      agent ? h('div', { class: 'za-fix' }, h('img', { class: 'za-face', src: '/assets/theme/jjumi-face.svg', alt: '' }), fix, fixBtn) : '',
      list, h('div', { class: 'zq-foot zq-sticky' }, count, all));
    const answers = c => {
      if (c.type === 'mc') return h('ul', { class: 'zq-opts' }, c.choices.map((x, i) => clean(x) && h('li', { class: i === c.ans ? 'is-right' : '' }, (i === c.ans ? '✓ ' : '') + x)));
      if (c.type === 'pair') return h('ul', { class: 'zq-opts' }, c.pairs.filter(p => clean(p.term)).map(p => h('li', {}, h('b', {}, p.term), ` ${p.meaning}`)));
      return h('ul', { class: 'zq-opts' }, h('li', { class: 'is-right' }, `✓ ${c.type === 'ox' ? c.ox : c.short}`));
    };
    function draw() {
      const left = cards.filter(c => !c.checked).length, hand = cards.filter(c => !c.checked && c.everyday).length;
      const lock = !!agent && fixing;   // 쭈미가 고치는 동안(R4-13)
      list.inert = lock; back.disabled = lock; all.disabled = lock;
      list.parentNode?.querySelector('.zq-undo')?.toggleAttribute('disabled', lock);
      list.replaceChildren(...cards.map((c, i) => h('li', { class: 'zq-checkcard' + (c.checked ? ' is-done' : '') },
        h('div', { class: 'zq-row' }, h('b', { class: 'zq-no' }, i + 1), c.level && h('span', { class: 'zq-chip' }, c.level), c.everyday && h('span', { class: 'zq-chip is-strong' }, '생활 예시, 선생님 확인'), h('span', { class: 'spacer' }),
          h('button', { type: 'button', class: 'btn-link', 'aria-label': `${i + 1}번 고치기`, onclick: () => edit({ title, cards }, i) }, '고치기'), h('button', { type: 'button', class: 'btn-link', 'aria-label': `${i + 1}번 빼기`, onclick: () => { const [gone] = cards.splice(i, 1); keep(); if (!cards.length) { cards = [gone]; return toast('문제가 하나는 있어야 해요.'); } draw(); undo(gone, i); } }, '빼기'),
          h('button', { type: 'button', class: 'zq-mark', 'data-i': i, 'aria-pressed': String(c.checked), onclick: () => { c.checked = !c.checked; keep(); draw(); list.querySelector(`[data-i="${i}"]`)?.focus(); } }, c.checked ? '✓ 확인함' : '확인')),
        h('p', { class: 'zq-checkq' }, c.type === 'pair' ? PAIR_Q : c.q), answers(c),
        c.explain && h('p', { class: 'zq-hint' }, `풀이: ${c.explain}`), c.evidence && h('p', { class: 'zq-proof' }, `자료에 있는 문장: ${c.evidence}`),
        c.everyday && !c.checked && h('p', { class: 'zq-hint' }, '자료에 없는 상황으로 바꿨어요. 정답이 맞는지 꼭 봐 주세요.'))));
      count.textContent = left ? `${cards.length}문제 가운데 ${cards.length - left}문제 확인했어요` : '모두 확인했어요';
      all.textContent = left && left !== hand ? '모두 확인하고 저장' : '저장하기';
    }
    function undo(gone, i) { const b = btn(`${i + 1}번 되돌리기`, () => { cards.splice(i, 0, gone); keep(); b.remove(); draw(); }); list.parentNode.querySelector('.zq-undo')?.remove(); b.classList.add('zq-undo'); count.after(b); }
    function confirmAll() {
      for (const c of cards) if (!c.everyday) c.checked = true;
      keep(); draw();
      const i = cards.findIndex(c => !c.checked);
      if (i < 0) return save();
      const b = list.querySelector(`[data-i="${i}"]`); b.closest('li').scrollIntoView({ block: 'center' }); b.focus({ preventScroll: true });
      toast('생활 예시 문제는 하나씩 확인을 눌러 주세요.');
    }
    draw(); focusTo(t);
  }

  // ================= 카드 쓰기 =================
  let fromReview = false;
  function edit(d, i) {
    fromReview = i !== undefined;
    onList = null; title = d.title || '';
    cards = d.cards.map(c => ({ ...blankCard(), ...c, id: ++seq }));
    at = i ?? Math.max(0, cards.findIndex(c => !c.checked));
    const name = h('input', { type: 'text', class: 'zq-title', maxlength: 60, placeholder: '퀴즈 이름', 'aria-label': '퀴즈 이름', value: title });
    name.addEventListener('input', () => { title = name.value; keep(); });
    ui = { strip: h('ol', { class: 'zq-strip', 'aria-label': '문제 목록' }), desk: h('div', { class: 'zq-desk' }), save: btn('저장하기', save, 'btn-primary'), add: btn('문제 더하기', () => addCard()) };
    root.replaceChildren(h('div', { class: 'zq-head' }, fromReview ? btn('문제 확인', () => { cards = cards.filter(c => !isBlank(c)); review(); }) : btn(onExit ? '뒤로' : '목록', leaveEdit), name, aiBtn('문서에서 만들기'), ui.save), h('div', { class: 'zq-bench' }, h('div', { class: 'zq-side' }, ui.strip, ui.add), ui.desk));
    strip(); desk('first');
  }
  function leaveEdit() {
    if (dirty && cards.some(c => !isBlank(c)) && !window.confirm('저장하지 않고 나갈까요? 쓰던 문제는 이 창을 닫기 전까지 남아 있어요.')) return;
    exit();
  }
  const nameOf = c => clean(c.type === 'pair' ? c.pairs.map(p => p.term).filter(Boolean).join(', ') : c.q) || '빈 카드';
  function strip() {
    ui.strip.replaceChildren(...cards.map((c, i) => h('li', {}, h('button', { type: 'button', class: 'zq-thumb' + (c.checked ? '' : ' is-check'), 'aria-current': i === at ? 'true' : null, onclick: () => go(i) }, h('b', {}, i + 1), h('span', {}, nameOf(c)), !c.checked && h('em', {}, '확인 필요')))));
    ui.add.disabled = cards.length >= MAX_ITEMS;
    ui.strip.children[at]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }
  const retitle = () => { const s = ui.strip.children[at]?.querySelector('span'); if (s) s.textContent = nameOf(cards[at]); };
  function go(i, f) { at = Math.max(0, Math.min(cards.length - 1, i)); strip(); desk(f); }
  function addCard(card) {
    if (cards.length >= MAX_ITEMS) return toast(`한 꾸러미에 ${MAX_ITEMS}문제까지예요.`);
    cards.splice(at + 1, 0, card || blankCard(cards[at]?.type)); keep(); go(at + 1, 'first');
  }
  function removeCard() {
    const gone = cards[at], i = at;
    cards.splice(i, 1);
    if (!cards.length) cards.push(blankCard(gone.type));
    keep(); go(Math.min(i, cards.length - 1));
    if (isBlank(gone)) return;
    ui.desk.append(btn('방금 뺀 문제 되돌리기', () => { if (cards.length === 1 && isBlank(cards[0])) cards = []; cards.splice(i, 0, gone); keep(); go(i); }, 'btn-link'));
  }

  // 지금 카드 그리기. focus: 'first' 첫 칸, 'check' 확인 단추, 아니면 칸 이름(problemOf 의 at)
  let note = () => {};
  function desk(focus) {
    const c = cards[at], f = {};   // f: 칸 이름 → 요소
    const order = [];              // Enter 로 옮겨 갈 차례
    const field = (id, get, set, o = {}) => {
      const x = h(o.area ? 'textarea' : 'input', { type: o.area ? null : 'text', rows: o.area ? 2 : null, class: 'zq-in ' + (o.cls || ''), maxlength: o.max, placeholder: o.ph, 'aria-label': o.label, autocomplete: 'off' });
      x.value = get();
      x.addEventListener('input', () => { set(x.value); keep(); retitle(); note(''); });
      f[id] = x; if (o.order !== false) order.push(id);
      return x;
    };
    const warn = h('p', { class: 'zq-warn', role: 'status' });
    note = t => { warn.textContent = t; };
    const complain = () => { const p = problemOf(c); if (!p) return false; note(p.text); f[p.at]?.focus(); return true; };
    const next = btn('다음 문제', () => forward());
    const forward = () => { if (complain()) return; if (at === cards.length - 1) addCard(); else go(at + 1, 'first'); };
    const afterPick = () => { keep(); note(''); if (!problemOf(c) && c.checked) next.focus(); };

    const seg = h('div', { class: 'zq-seg', role: 'group', 'aria-label': '문제 종류' }, TYPES.map(([k, name]) => h('button', { type: 'button', 'aria-pressed': String(k === c.type), onclick: () => { c.type = k; keep(); strip(); desk('first'); } }, name)));
    const body = h('div', { class: 'zq-card zq-paper' });
    if (c.type !== 'pair') body.append(field('q', () => c.q, v => { c.q = v; }, { area: true, cls: 'zq-in-q', max: 300, ph: '문제를 적어요', label: '문제' }));
    if (c.type === 'mc') {
      const marks = [];
      const paint = () => marks.forEach((m, i) => { const on = c.ans === i; m.setAttribute('aria-pressed', String(on)); m.parentNode.classList.toggle('is-right', on); m.textContent = on ? '✓ 정답' : '정답으로'; });
      body.append(h('div', { class: 'zq-choices' }, c.choices.map((_, i) => {
        const m = h('button', { type: 'button', class: 'zq-mark', 'aria-label': `보기 ${i + 1} 정답으로 고르기`, onclick: () => { if (!clean(c.choices[i])) { note('보기를 먼저 적어 주세요'); return f[`c${i}`].focus(); } c.ans = i; paint(); afterPick(); } });
        marks.push(m); f[`a${i}`] = m;
        return h('div', { class: 'zq-choice' }, badge(i), field(`c${i}`, () => c.choices[i], v => { c.choices[i] = v; }, { max: 100, ph: `보기 ${i + 1}`, label: `보기 ${i + 1}` }), m);
      })), h('p', { class: 'zq-hint' }, '보기는 두 개만 적어도 돼요.'));
      paint();
    } else if (c.type === 'ox') {
      const bs = ['O', 'X'].map((v, i) => f[`o${i}`] = h('button', { type: 'button', class: 'zq-choice', 'aria-label': `정답 ${v}`, onclick: () => { c.ox = v; paint(); afterPick(); } }, h('span', { class: 'zq-choice-text' }, v), h('span', { class: 'zq-tags' })));
      const paint = () => bs.forEach((b, i) => { const on = c.ox === 'OX'[i]; b.setAttribute('aria-pressed', String(on)); b.classList.toggle('is-right', on); b.lastChild.replaceChildren(...(on ? [h('b', {}, '✓ 정답')] : [])); });
      body.append(h('div', { class: 'zq-choices zq-choices--ox' }, bs)); paint();
    } else if (c.type === 'short') {
      body.append(field('s', () => c.short, v => { c.short = v; }, { cls: 'zq-in-s', max: 150, ph: '정답을 적어요', label: '정답' }), h('p', { class: 'zq-hint' }, '맞는 답이 여럿이면 쉼표로 나눠요. 띄어쓰기는 달라도 맞아요.'));
    } else {
      const rows = h('div', { class: 'zq-pairs' });
      const row = i => h('div', { class: 'zq-pair' }, badge(i), field(`t${i}`, () => c.pairs[i].term, v => { c.pairs[i].term = v; }, { max: 40, ph: '낱말', label: `낱말 ${i + 1}` }), field(`m${i}`, () => c.pairs[i].meaning, v => { c.pairs[i].meaning = v; }, { max: 100, ph: '뜻', label: `뜻 ${i + 1}` }));
      c.pairs.forEach((_, i) => rows.append(row(i)));
      const more = btn('낱말 더하기', () => { c.pairs.push({ term: '', meaning: '' }); rows.append(row(c.pairs.length - 1)); more.hidden = c.pairs.length >= MAX_PAIRS; f[`t${c.pairs.length - 1}`].focus(); });
      more.hidden = c.pairs.length >= MAX_PAIRS; f.more = more; body.append(rows, more);
    }
    if (c.type !== 'pair') {
      const ex = field('e', () => c.explain, v => { c.explain = v; }, { max: 300, ph: '정답과 함께 보여 줄 풀이', label: '풀이', order: false });
      body.append(h('details', { class: 'zq-more-in', open: !!c.explain }, h('summary', {}, '풀이 더하기'), ex));
    }
    // AI 가 만든 문제: 근거 문장과 확인
    const check = !c.checked && h('div', { class: 'zq-check' }, h('div', { class: 'zq-grow' }, h('b', {}, '확인 필요'), h('p', {}, c.evidence ? `자료에 있는 문장: ${c.evidence}` : '정답이 맞는지 봐 주세요.')), btn('정답이 맞아요', () => {
      if (complain()) return;
      c.checked = true; keep();
      const n = cards.findIndex((x, i) => i > at && !x.checked), m = n >= 0 ? n : cards.findIndex(x => !x.checked);
      if (m >= 0) return go(m, 'check');
      go(at); toast('모두 확인했어요. 저장하면 쓸 수 있어요.'); ui.save.focus();
    }, 'btn-primary'));
    ui.save.className = (cards.some(x => !x.checked) ? 'btn-ghost' : 'btn-primary') + ' zq-big';
    const move = d => { const j = at + d; if (j < 0 || j >= cards.length) return; [cards[at], cards[j]] = [cards[j], cards[at]]; keep(); go(j); };
    const link = (text, fn, off) => h('button', { type: 'button', class: 'btn-link', disabled: off, onclick: fn }, text);
    const tools = h('div', { class: 'zq-tools' }, link('앞으로', () => move(-1), at === 0), link('뒤로', () => move(1), at === cards.length - 1), link('복사', () => addCard({ ...JSON.parse(JSON.stringify(c)), id: ++seq })), link('빼기', removeCard), warn, h('span', { class: 'spacer' }), c.checked && next);
    ui.desk.replaceChildren(...[seg, check, body, tools].filter(Boolean)); retap(body, 'zq-in');

    // Enter: 다음 칸. 한글을 조합하는 중의 Enter 는 글자를 끝내는 것이라 넘기지 않는다
    body.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.shiftKey || !e.target.matches('.zq-in')) return;
      e.preventDefault();
      const id = Object.keys(f).find(k => f[k] === e.target), i = order.indexOf(id), nx = order[i + 1], empty = !clean(e.target.value);
      if (id === 'e') { if (c.checked) forward(); return; }
      // 셋째 보기부터 빈칸, 셋째 낱말부터 빈칸에서 Enter 를 누르면 다 적은 것으로 본다
      const ended = empty && (c.type === 'mc' ? i >= 3 : c.type === 'pair' && i >= 4 && id[0] === 't');
      if (nx && !ended) return f[nx].focus();
      if (c.type === 'pair' && !ended && c.pairs.length < MAX_PAIRS && !problemOf(c)) return f.more.click();
      if (c.checked) forward(); else complain();
    });
    if (focus === 'first') (c.checked ? f[order[0]] : check.querySelector('button'))?.focus();
    else if (focus === 'check') check && check.querySelector('button').focus();
    else if (focus) f[focus]?.focus();
  }

  let saving = false;
  async function save() {
    if (saving) return;
    const full = cards.filter(c => !isBlank(c));   // 빈 카드는 조용히 뺀다
    if (!full.length) { go(0, 'first'); return note('문제를 하나 이상 적어 주세요'); }
    const bad = cards.findIndex(c => !isBlank(c) && problemOf(c));
    if (bad >= 0) { const p = problemOf(cards[bad]); if (ui.review) edit({ title, cards }, bad); go(bad, p.at); return note(p.text); }
    cards = full; at = Math.min(at, cards.length - 1);
    const name = clean(title) || todayTitle(), { main, words } = splitForSave(cards.map(toItem));
    const btnNow = ui.save;
    saving = true; btnNow.disabled = true; btnNow.textContent = '저장하는 중…';
    try {
      if (words.length) {   // 낱말 꾸러미를 먼저 담고, 성공하면 카드에서 뺀다(다시 눌러도 두 번 담기지 않게)
        const wname = `${name.slice(0, 54)} 낱말`;
        await api.teacherCall('POST', quizPath, { title: wname, items: words, source });
        cards = cards.filter(c => c.type !== 'pair'); at = Math.min(at, cards.length - 1); keep();
        toast(`낱말은 '${wname}' 꾸러미로 따로 담았어요.`, 6000);
      }
      if (qid) await api.teacherCall('PUT', `${quizPath}/${encodeURIComponent(qid)}`, { title: name, items: main });
      else qid = (await api.teacherCall('POST', quizPath, { title: name, items: main, source })).qid;
      if (dead) return;
      dropDraft(); title = name;
      const left = main.filter(i => !i.checked).length;
      if (!left) return onDone?.({ qid, title: name, count: main.length });
      toast(`저장했어요. 확인할 문제가 ${left}개 남았어요.`); go(Math.max(0, cards.findIndex(c => !c.checked)), 'check');
    } catch (e) { if (!dead) { toast(errText(e), undefined, { error: true }); if (ui?.review) review(); else { strip(); desk(); } } }
    finally { saving = false; btnNow.disabled = false; btnNow.textContent = '저장하기'; }
  }

  // ================= 문서에서 자동으로 만들기 =================
  function importView() {
    onList = null;
    const had = cards.filter(c => !isBlank(c)), hadTitle = title, inEdit = !!ui && !ui.review;
    const goBack = () => { if (inEdit) { const d = dirty; edit({ title: hadTitle, cards: had.length ? had : [blankCard()] }); dirty = d; } else exit(); };
    let theFile = null;   // 글자 읽기(OCR)에 다시 쓴다
    const ocrBox = h('div', { class: 'zq-ocr', hidden: true });
    const chosen = new Set();   // 선생님이 그림을 보고 고른 쪽(R4-01). 처음에는 아무 쪽도 고르지 않는다
    const sure = h('input', { type: 'checkbox', class: 'zq-ocr-sure' });
    let thumbUrls = [], thumbGen = 0;
    let pages = [], picked = new Set(), fileName = '', edited = false, busy = false, say = '', grade = 4, want = 10;
    const kinds = new Set(['mc4', 'ox', 'short']);
    try { grade = Number(localStorage.getItem('zq_grade')) || 4; } catch { /* 무시 */ }
    const file = h('input', { type: 'file', class: 'sr-only', tabindex: '-1', accept: '.pdf,.hwp,.hwpx,.pptx,.txt,.png,.jpg,.jpeg,.webp', 'aria-label': '문서 고르기' });
    const text = h('textarea', { class: 'zq-in zq-src', rows: 8, maxlength: TEXT_MAX, placeholder: '수업 자료 글을 붙여 넣거나, 문서를 여기에 놓아요', 'aria-label': '수업 자료 글' });
    const state = h('p', { class: 'zq-hint', role: 'status' }), pageBox = h('div', { class: 'zq-pills zq-pages', role: 'group', 'aria-label': '쓸 쪽 고르기' });
    const ok = h('input', { type: 'checkbox' });
    const make = btn('바로 만들기', generate);
    const talk = btn('쭈미와 만들기', chat, 'btn-primary');
    const pills = (label, list, on, pick) => {
      const r = h('div', { class: 'zq-pills', role: 'group', 'aria-label': label });
      for (const [name, v] of list) r.append(h('button', { type: 'button', class: 'zq-pill', 'aria-pressed': String(on(v)), onclick: () => { pick(v); [...r.children].forEach((b, i) => b.setAttribute('aria-pressed', String(on(list[i][1])))); ready(); } }, name));
      return r;
    };
    function ready() {
      const n = text.value.trim().length;
      make.disabled = busy || n < TEXT_MIN || !ok.checked || !kinds.size;
      talk.disabled = busy || n < TEXT_MIN || !ok.checked;
      if (!busy) state.textContent = n && n < TEXT_MIN ? `글이 조금 더 필요해요. ${TEXT_MIN}자 이상이면 돼요.` : n >= TEXT_MAX - 10 ? '20,000자까지만 담았어요.' : say;
    }
    const fill = () => { text.value = buildSourceText(pages, [...picked]); edited = false; ok.checked = false; ready(); };
    const LABEL = { short: '글이 적어요', empty: '글이 없어요', image: '사진이에요', failed: '못 읽었어요' };
    function drawPages() {
      pageBox.replaceChildren(...(pages.length < 2 ? [] : pages.map(p => h('button', { type: 'button', class: 'zq-pill', disabled: !p.text, 'aria-pressed': String(picked.has(p.n)), title: p.reason || p.text.slice(0, 80), onclick: () => {
        if (edited && !window.confirm('쪽을 바꾸면 고친 글이 처음으로 돌아가요. 바꿀까요?')) return;
        if (picked.has(p.n)) picked.delete(p.n); else picked.add(p.n);
        fill(); drawPages();
      } }, `${p.n}쪽`, LABEL[p.status] && h('small', {}, LABEL[p.status])))));
    }
    async function take(fl) {
      if (!fl || busy) return;
      if (edited && text.value.trim() && !window.confirm('적어 둔 글 대신 문서의 글을 넣을까요?')) return;
      busy = true; state.textContent = '글을 뽑고 있어요…'; ready();
      const r = await extractFromFile(fl);
      if (dead) return;
      busy = false; pages = r.pages; fileName = fl.name; theFile = fl; chosen.clear(); sure.checked = false; picked = new Set(pages.filter(p => p.status === 'ok').map(p => p.n));
      const s = summarize(pages);
      say = s.failed === s.total ? pages[0].reason : !picked.size ? '이 문서에는 뽑을 글이 없어요. 글을 붙여 넣어 주세요.' : '글을 뽑았어요. 읽어 보고 필요 없는 부분은 지워 주세요.';
      fill(); drawPages(); drawOcr();
    }
    // 글자가 없는 쪽(사진, 스캔): 쪽마다 작은 그림을 보여 주고, 선생님이 고른 쪽만(R4-01),
    // '학생 얼굴, 이름, 글씨가 없는 수업 자료예요'에 표시해야(R4-02) 그 쪽 그림을 Upstage 로 보내 글을 읽는다. 한 번에 20쪽까지
    function drawOcr() {
      const cands = pages.filter(p => p.ocrCandidate && !p.ocr);   // 한 번 읽어 본 쪽은 다시 보내지 않는다
      for (const u of thumbUrls) URL.revokeObjectURL(u);
      thumbUrls = []; const gen = ++thumbGen;
      ocrBox.hidden = !cands.length || !theFile;
      if (ocrBox.hidden) return ocrBox.replaceChildren();
      for (const n of [...chosen]) if (!cands.some(p => p.n === n)) chosen.delete(n);
      const go = btn('', sendOcr, 'btn-primary zq-ocr-go');
      const sync = () => {
        const n = ocrTargets(pages, chosen).length;
        go.textContent = n ? `고른 ${n}쪽 글자 읽기` : '읽을 쪽을 골라 주세요';
        go.disabled = busy || !n || !sure.checked;
      };
      sure.onchange = sync;
      const imgs = [];
      const thumbs = h('div', { class: 'zq-ocr-thumbs', role: 'group', 'aria-label': '글자를 읽을 쪽 고르기' }, cands.map(p => {
        const img = h('img', { alt: '', width: 96 }); imgs.push([p.n, img]);
        const b = h('button', { type: 'button', class: 'zq-ocr-thumb', 'aria-pressed': String(chosen.has(p.n)), 'aria-label': `${p.n}쪽 그림, 눌러서 고르기`, onclick: () => {
          if (chosen.has(p.n)) chosen.delete(p.n);
          else if (ocrTargets(pages, chosen).length >= OCR_MAX) return toast(`한 번에 ${OCR_MAX}쪽까지 고를 수 있어요.`);
          else chosen.add(p.n);
          sure.checked = false;   // 고른 쪽이 바뀌면 다시 확인받는다(R4 재확인)
          b.setAttribute('aria-pressed', String(chosen.has(p.n))); sync();
        } }, img, h('span', {}, `${p.n}쪽`));
        return b;
      }));
      // 작은 그림은 하나씩 차례로 그린다(쪽이 많은 PDF 에서 한꺼번에 그리지 않게). 상자를 다시 그리면 멈춘다
      (async () => {
        for (const [n, img] of imgs) {
          if (dead || gen !== thumbGen) return;
          try { const u = URL.createObjectURL(await pageImage(theFile, n, { edge: 240, quality: 0.7 })); if (gen !== thumbGen) { URL.revokeObjectURL(u); return; } thumbUrls.push(u); img.src = u; }
          catch { img.replaceWith(h('span', { class: 'zq-hint' }, '그림 없음')); }
        }
      })();
      ocrBox.replaceChildren(
        h('p', { class: 'zq-hint' }, '사진이나 스캔한 쪽이 있어요. 그림을 보고 글자를 읽을 쪽만 골라 주세요. 고른 쪽의 그림만 Upstage 로 보내요.'),
        thumbs,
        h('div', { class: 'zq-row' }, h('label', { class: 'check zq-grow' }, sure, h('span', {}, '고른 쪽은 학생 얼굴, 이름, 글씨가 없는 수업 자료예요')), go));
      sync();
    }
    async function sendOcr() {
      const todo = ocrTargets(pages, chosen);
      if (busy || !todo.length || !sure.checked) return;
      busy = true; ready();
      for (const b of ocrBox.querySelectorAll('button')) b.disabled = true;
      let done = 0, bad = 0;
      for (const p of todo) {
        state.textContent = `사진에서 글자를 읽고 있어요(${done + bad + 1}/${todo.length})…`;
        try {
          const r = await api.quizOcr(rid, markConfirmed(await pageImage(theFile, p.n)), { confirmed: true });
          if (dead) return;
          pages = pages.map(x => x.n === p.n ? ocrPage(x, r.text) : x);
          if (pages.find(x => x.n === p.n).status === 'ok') picked.add(p.n);
          done++;
        } catch (e) { bad++; say = errText(e); if (e.status === 429 || e.status === 503 || e.status === 400) break; }
      }
      busy = false; chosen.clear(); sure.checked = false;   // 다음에 보낼 때 다시 고르고 다시 확인한다
      say = done ? `${done}쪽의 글자를 읽었어요. 틀린 글자가 있을 수 있으니 읽어 보고 고쳐 주세요.` + (bad ? ` ${bad}쪽은 읽지 못했어요.` : '') : say || '글자를 찾지 못했어요.';
      fill(); drawPages(); drawOcr();
    }
    file.addEventListener('change', () => { take(file.files[0]); file.value = ''; });
    text.addEventListener('input', () => { edited = true; ready(); });
    ok.addEventListener('change', ready);
    const zone = h('div', { class: 'zq-drop' }, text);
    for (const ev of ['dragenter', 'dragover']) zone.addEventListener(ev, e => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); zone.classList.add('is-over'); } });
    for (const ev of ['dragleave', 'drop']) zone.addEventListener(ev, () => zone.classList.remove('is-over'));
    zone.addEventListener('drop', e => { const x = e.dataTransfer?.files?.[0]; if (x) { e.preventDefault(); take(x); } });

    // 쭈미와 이야기하며 만들기: 학년과 글만 넘긴다(문제 수와 종류는 쭈미가 묻는다)
    function chat() {
      if (busy || talk.disabled) return;
      try { localStorage.setItem('zq_grade', String(grade)); } catch { /* 무시 */ }
      const body = buildSourceText(extractFromText(text.value).pages, [1]);
      box.hidden = true;
      const c = mountAgentChat(root, { api, rid, text: body, grade,
        onBack: () => { c.destroy(); box.hidden = false; ready(); },
        onItems: items => {
          if (dead) return;
          agent = { text: body, grade };
          source = clean(fileName).slice(0, 200) || source;
          title = hadTitle || clean(fileName).replace(/\.[^.]+$/, '').slice(0, 60);
          cards = [...had, ...items.slice(0, MAX_ITEMS - had.length).map(toCard)]; keep();
          setTimeout(() => { if (!dead) { c.destroy(); review(); } }, 1200);   // 쭈미의 마지막 말을 잠깐 읽게
        } });
    }
    const call = body => api.quizGenerate(rid, body, grade, [...kinds], { confirmed: true, count: want });
    async function generate() {
      if (busy || make.disabled) return;
      busy = true; ready();
      try { localStorage.setItem('zq_grade', String(grade)); } catch { /* 무시 */ }
      const body = buildSourceText(extractFromText(text.value).pages, [1]);
      const wait = h('div', { class: 'zq-stage zq-end', role: 'status' }, h('div', { class: 'zq-think', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), h('h2', { class: 'zq-huge' }, '문제를 만들고 있어요'), h('p', { class: 'zq-hint' }, '1분쯤 걸릴 수 있어요.'));
      box.hidden = true; root.append(wait);
      try {
        const t0 = Date.now(); let r;
        try { r = await call(body); }
        catch (e) {   // 20초에 끊기는 판: 서버는 계속 만들어 담아 두므로, 잠시 뒤 같은 글로 다시 물으면 담아 둔 것을 준다
          if (e.status !== 0 || Date.now() - t0 < 15000 || !navigator.onLine) throw e;
          await new Promise(s => setTimeout(s, 15000));
          if (dead) return;
          r = await call(body);
        }
        if (dead) return;
        const made = pickCount(r.items, Math.min(want, MAX_ITEMS - had.length)).map(toCard);
        source = clean(fileName).slice(0, 200) || source;
        title = hadTitle || clean(fileName).replace(/\.[^.]+$/, '').slice(0, 60); cards = [...had, ...made]; keep(); review();
      } catch (e) {
        if (dead) return;
        wait.remove(); box.hidden = false; busy = false; ready();
        if (aiOff(e)) { setAi(false); toast('지금은 자동으로 만들 수 없어요. 직접 만들어 주세요.', undefined, { error: true }); return goBack(); }
        say = errText(e); ready(); toast(say, undefined, { error: true });
      }
    }
    const t = h('h2', {}, '문서에서 자동으로 만들기');
    const box = h('div', { class: 'zq-import' },
      h('div', { class: 'zq-head' }, btn('뒤로', goBack), t, h('span', { class: 'spacer' }), btn('문서 고르기', () => file.click(), 'btn-ghost'), file),
      pageBox, ocrBox, zone, state,
      h('div', { class: 'zq-row' }, h('span', { class: 'zq-label' }, '학년'), pills('학년', [1, 2, 3, 4, 5, 6].map(g => [String(g), g]), v => v === grade, v => { grade = v; })),
      h('div', { class: 'zq-row' }, h('span', { class: 'zq-label' }, '문제 수'), pills('문제 수', [['5', 5], ['10', 10]], v => v === want, v => { want = v; })),
      h('div', { class: 'zq-row' }, h('span', { class: 'zq-label' }, '종류'), pills('문제 종류', [['보기 고르기', 'mc4'], ['O X', 'ox'], ['짧은 답', 'short'], ['낱말과 뜻', 'pair']], v => kinds.has(v), v => { if (kinds.has(v)) kinds.delete(v); else kinds.add(v); })),
      h('div', { class: 'zq-foot' }, h('label', { class: 'check zq-grow' }, ok, h('span', {}, '학생 이름, 연락처, 학생이 쓴 글이 없어요')), make, talk),
      h('p', { class: 'zq-hint' }, '쭈미와 만들면 쭈미가 몇 가지를 묻고, 만든 문제를 스스로 다시 풀어 봐요. 바로 만들기는 고른 대로 한 번에 만들어요.'));
    root.replaceChildren(box); ready(); focusTo(t);
  }

  // ---- 시작 ----
  const listBad = () => { failed = true; if (!dead) onList?.(); };
  api.watchQuery(`class_rooms/${rid}/quizzes`, { orderBy: ['updatedAt', 'desc'], limit: 30 }, d => { quizzes = d; failed = false; if (!dead) onList?.(); }, listBad)
    .then(f => { if (dead) f?.(); else offs.push(f); }).catch(listBad);
  if (qid) {
    let got = false;
    const id = qid, none = () => { if (!got && !dead) { got = true; exit(); } };
    root.append(h('p', { class: 'zq-hint' }, '퀴즈를 여는 중…'));
    api.watchDoc(`class_rooms/${rid}/quizzes/${id}`, d => { if (got || dead) return; if (!d) return none(); got = true; openQuiz({ id, ...d }); }, none)
      .then(f => { if (dead || got) f?.(); else offs.push(f); }).catch(none);
  } else if (start === 'auto') importView();
  else if (start === 'new') {
    const d = readDraft();
    if (d && window.confirm('쓰던 퀴즈가 남아 있어요. 이어서 쓸까요?')) { qid = d.qid || ''; source = d.source || ''; edit(d); dirty = true; } else { dropDraft(); edit({ cards: [blankCard()] }); }
  } else home();

  return { destroy() { dead = true; for (const f of offs) { try { f?.(); } catch { /* 무시 */ } } offs = []; root.remove(); } };
}
