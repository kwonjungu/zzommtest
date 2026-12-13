// 퀴즈 도우미 쭈미와 이야기하며 만들기(서버 lib/quiz-agent.js).
//   const chat = mountAgentChat(el, { api, rid, text, grade, onItems(items, say), onBack });  chat.destroy()
//   쭈미가 자료를 읽고 많아야 세 번 묻는다. 선생님은 답 단추를 누르거나 직접 적는다. '이대로 만들어 줘'로 언제든 건너뛴다.
//   문제를 만들면 쭈미가 정답을 가린 채 다시 풀어 보고, 답이 헷갈리는 문제는 뺀 뒤 onItems 로 넘긴다.
// 고치기는 reviseItems 로 따로 부른다(문제 확인 화면에서).
import { h, toast, errText } from './ui.js';

const GO = '이대로 만들어 줘';
const face = () => h('img', { class: 'za-face', src: '/assets/theme/jjumi-face.svg', alt: '' });

export function mountAgentChat(el, { api, rid, text, grade, onItems, onBack }) {
  let dead = false, busy = false, turns = [], last = '', plan = null, ready = false;
  const log = h('ol', { class: 'za-log', 'aria-live': 'polite', 'aria-label': '쭈미와 나눈 이야기' });
  const chips = h('div', { class: 'za-chips', role: 'group', 'aria-label': '눌러서 답하기' });
  const input = h('input', { type: 'text', class: 'zq-in za-in', maxlength: 200, placeholder: '직접 적어도 돼요', 'aria-label': '쭈미에게 할 말' });
  const send = h('button', { type: 'button', class: 'btn-primary zq-big', onclick: () => answer(input.value) }, '보내기');
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); answer(input.value); } });
  const root = h('section', { class: 'za', 'aria-label': '쭈미와 퀴즈 만들기' },
    h('div', { class: 'zq-head' }, h('button', { type: 'button', class: 'btn-plain zq-big', onclick: () => onBack?.() }, '뒤로'), h('h2', {}, '쭈미와 퀴즈 만들기')),
    log, chips, h('div', { class: 'za-send' }, input, send));
  el.append(root);

  const line = (who, words) => { const li = h('li', { class: 'za-msg is-' + who }, who === 'jjumi' ? face() : '', h('p', {}, words)); log.append(li); li.scrollIntoView({ block: 'nearest' }); return li; };
  const thinking = words => { const li = line('jjumi', ''); li.classList.add('is-busy'); li.querySelector('p').append(h('span', { class: 'zq-think', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), h('span', { class: 'sr-only' }, words)); return li; };
  const lock = on => { busy = on; for (const b of root.querySelectorAll('.za-chips button, .za-send button')) b.disabled = on; input.disabled = on; };
  const offer = list => chips.replaceChildren(...[...list, GO].filter((x, i, a) => a.indexOf(x) === i).map(c => h('button', { type: 'button', class: 'zq-pill' + (c === GO ? ' za-go' : ''), onclick: () => answer(c) }, c)));
  const call = body => api.quizAgent(rid, { text, grade, confirmed: true, turns, ...body });
  const fail = (e, again) => {
    if (dead) return;
    line('jjumi', '앗, 지금은 대답하지 못했어요. ' + errText(e));
    chips.replaceChildren(h('button', { type: 'button', class: 'zq-pill', onclick: again }, '다시 해 보기'), h('button', { type: 'button', class: 'zq-pill', onclick: () => onBack?.() }, '혼자 만들기로'));
    lock(false);
  };

  async function ask() {
    lock(true); const wait = thinking('쭈미가 자료를 읽고 있어요');
    try {
      const r = await call({ step: 'ask' });
      if (dead) return;
      wait.remove(); last = r.say; plan = r.plan; ready = r.ready;
      line('jjumi', r.say);
      if (r.ready) return make();
      offer(r.chips || []); lock(false); input.focus();
    } catch (e) { wait.remove(); fail(e, ask); }
  }
  async function make() {
    chips.replaceChildren(); lock(true);
    const wait = thinking('쭈미가 문제를 만들고 다시 풀어 보는 중이에요');
    try {
      const r = await call({ step: 'make', plan });
      if (dead) return;
      wait.remove(); line('jjumi', r.say);
      onItems(r.items, r.say);
    } catch (e) { wait.remove(); fail(e, make); }
  }
  function answer(words) {
    const said = String(words || '').trim();
    if (busy || !said) return;
    input.value = ''; line('me', said);
    if (said === GO) return make();
    turns.push({ ask: last, answer: said });
    return ready ? make() : ask();
  }
  ask();
  return { destroy() { dead = true; root.remove(); } };
}

// 문제 확인 화면에서: 지금 문제(items)를 부탁(want)대로 고친다 → { say, remove:[번호], change:[{no, item}], add:[item] }
export const reviseItems = (api, rid, { text, grade, items, want }) => api.quizAgent(rid, { step: 'revise', text, grade, confirmed: true, items, want });
