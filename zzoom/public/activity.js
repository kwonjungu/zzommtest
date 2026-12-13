// 활동 결과(선생님만): 이번 수업에서 학생마다 질문에 낸 답과 그린 양을 실시간 표로 본다. 열어 둔 동안만 4초마다 새로 받는다.
//   openActivity({ lid, seats, api, getPeople, getNicks }) → { close() }
import { h, toast, errText } from './ui.js';

const EVERY = 8000;   // 열어 둔 동안만, 화면이 보일 때만(감사 F-2)
const OX = ['O', 'X'];

export function openActivity({ lid, seats, api, getPeople = () => ({}), getNicks = () => ({}) }) {
  let data = null, timer = 0, dead = false, picked = '', shape = '', failed = false, reveal = false, identityReveal = false;   // 답과 학생 정보는 화면에 비출 때를 생각해 기본 가림
  const body = h('div', { class: 'act-body' }, h('p', { class: 'muted' }, '불러오는 중이에요.'));
  const sum = h('p', { class: 'act-sum', role: 'status' });
  const dlg = h('dialog', { class: 'sheet act' },
    h('div', { class: 'sheet-head' }, h('h2', {}, '활동 결과'), h('button', { class: 'btn-plain', type: 'button', onclick: () => dlg.close() }, '닫기')), sum, body);
  document.body.append(dlg);
  dlg.addEventListener('close', close);
  dlg.showModal();

  const answer = (p, v) => v === undefined ? '' : v?.unsure === true ? '잘 모르겠어요' : p.kind === 'short' ? String(v) : (p.options || OX)[v] ?? '';
  function draw() {
    if (!data) return;
    const key = JSON.stringify([data.polls, data.strokes, picked, reveal, identityReveal, getNicks(), Object.keys(getPeople())]);
    if (key === shape) return;
    shape = key;
    const nicks = getNicks(), people = getPeople();
    const nos = Array.from({ length: seats }, (_, i) => i + 1).filter(no => people[no] || nicks[no] || data.polls.some(p => no in p.answers) || data.strokes[no]);
    const open = data.polls.filter(p => p.status === 'open').at(-1);
    sum.textContent = open ? `지금 질문에 ${Object.keys(open.answers).length}명이 응답했어요.` : data.polls.length ? `질문 ${data.polls.length}개` : '';
    if (!nos.length) { body.replaceChildren(h('p', { class: 'muted' }, '학생이 들어오면 여기에 나와요.')); return; }
    const focus = data.polls.find(p => p.pid === picked);
    const table = h('table', { class: 'act-table' },
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '학생'),
        data.polls.map((p, i) => h('th', { scope: 'col' }, h('button', { class: 'act-q', type: 'button', 'aria-pressed': String(p.pid === picked), title: p.question, onclick: () => { picked = p.pid === picked ? '' : p.pid; draw(); } }, `질문 ${i + 1}`, p.status === 'open' ? h('span', { class: 'on-air' }, '지금') : ''))),
        h('th', { scope: 'col' }, '그린 횟수'))),
      h('tbody', {}, nos.map((no, i) => h('tr', {}, h('th', { scope: 'row' }, identityReveal ? `${no}번 ${nicks[no] || ''}` : `학생 ${i + 1}`),
        data.polls.map(p => { const a = answer(p, p.answers[no]); return h('td', { class: a ? '' : 'act-none' }, a || (p.status === 'open' ? '푸는 중' : '안 냄')); }),
        h('td', {}, data.strokes[no] ? String(data.strokes[no]) : h('span', { class: 'act-none' }, '0'))))));
    const show = h('button', { class: reveal ? 'btn-plain' : 'btn-primary', type: 'button', onclick: () => { reveal = !reveal; shape = ''; draw(); } }, reveal ? '학생별 답 가리기' : '학생별 답 보기');
    const identity = h('button', { class: identityReveal ? 'btn-plain' : 'btn-primary', type: 'button', onclick: () => { identityReveal = !identityReveal; shape = ''; draw(); } }, identityReveal ? '번호와 별명 가리기' : '번호와 별명 보기');
    if (!reveal) table.querySelectorAll('tbody td').forEach(td => { td.textContent = td.classList.contains('act-none') ? '·' : '●'; });
    body.replaceChildren(h('div', { class: 'row act-tools' }, show, identity, reveal || identityReveal ? '' : h('span', { class: 'muted small' }, '학생별 답과 번호, 별명은 기본으로 가려요.')),
      focus ? detail(focus) : '', h('div', { class: 'act-scroll' }, table));
  }
  function detail(p) {
    const vals = Object.values(p.answers), groups = new Map();
    if (p.kind !== 'short') (p.options || OX).forEach(o => groups.set(o, 0));
    for (const v of vals) { const a = answer(p, v); groups.set(a, (groups.get(a) || 0) + 1); }
    const max = Math.max(1, ...groups.values());
    return h('section', { class: 'act-detail' }, h('h3', {}, p.question), h('ul', {}, [...groups].slice(0, 12).map(([o, n]) => h('li', {}, h('span', { class: 'act-opt' }, o), h('span', { class: 'act-track' }, h('span', { class: 'act-fill', style: `width:${Math.round(n / max * 100)}%` })), h('b', {}, `${n}명`)))));
  }
  async function load() {
    if (dead) return;
    if (!document.hidden) {
      try { data = await api.activity(lid); failed = false; if (!dead) draw(); }
      catch (e) { if (!dead && !data) body.replaceChildren(h('p', {}, errText(e))); else if (!failed) { failed = true; toast(errText(e)); } }
    }
    if (!dead) timer = setTimeout(load, EVERY);
  }
  function close() { if (dead) return; dead = true; clearTimeout(timer); if (dlg.open) dlg.close(); dlg.remove(); }
  load();
  return { close };
}
