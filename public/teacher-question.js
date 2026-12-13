// 선생님 질문 화면: 질문 만들기 양식(form)과 지금 띄운 질문의 답 모으기, 마감, 결과 공개(update 로 수업 문서를 받는다).
//   const q = mountTeacherQuestion(box, { lid, api });  q.update(lesson);  q.form(el, { now, onMade });  q.destroy();
import { h, toast, errText, fieldError, clearFieldError } from './ui.js';
import { resultHtml } from './polls.js';

export function mountTeacherQuestion(qbox, { lid, api }) {
  // ---- 지금 질문: 답 모으기, 마감, 결과 공개(교사만 보는 판) ----
  let qpid = '', qoff = null, qtimer = null, poll = null, tally = null;
  const picked = new Set();   // 짧은 답에서 공개할 것
  function stopQuestion() {
    clearInterval(qtimer); qtimer = null;
    try { qoff?.(); } catch { /* 무시 */ }
    qoff = null; qpid = ''; poll = null; tally = null; picked.clear();
    qbox.hidden = true; qbox.replaceChildren();
  }
  function update(lesson) {
    const st = lesson?.step;
    const pid = st?.kind === 'question' ? st.pid : '';
    if (!pid) { if (qpid) stopQuestion(); return; }
    if (pid === qpid) return;
    stopQuestion(); qpid = pid; qbox.hidden = false;
    api.watchDoc(`class_lessons/${lid}/polls/${pid}`, d => { if (qpid !== pid || !d) return; poll = d; drawQuestion(); loadTally(); }, () => {})
      .then(f => { if (qpid === pid) qoff = f; else f?.(); }).catch(e => toast(errText(e)));
    qtimer = setInterval(() => { if (!document.hidden && poll?.status === 'open') loadTally(); }, 3000);
  }
  async function loadTally() {
    const pid = qpid;
    if (!pid || poll?.shown) return;
    try { const t = await api.pollTally(lid, pid); if (pid === qpid) { tally = t; drawQuestion(); } } catch { /* 다음 번에 다시 */ }
  }
  function drawQuestion() {
    if (!poll) return;
    const pid = qpid, act = (fn, msg) => async ev => {
      ev.currentTarget.disabled = true;
      try { await fn(); if (msg) toast(msg); } catch (e) { toast(errText(e)); drawQuestion(); }
    };
    const body = h('div', { class: 'run-tally' });
    const res = poll.shown ? poll.result : tally;
    if (poll.kind === 'short' && !poll.shown) {
      body.append(h('p', { class: 'muted small' }, `${tally?.total || 0}명이 답했어요. 학생에게 보여 줄 답을 골라 주세요.`),
        h('div', { class: 'run-picks' }, (tally?.answers || []).map(a => {
          const c = h('input', { type: 'checkbox' }); c.checked = picked.has(a.text);
          c.addEventListener('change', () => { if (c.checked) picked.add(a.text); else picked.delete(a.text); });
          return h('label', { class: 'check' }, c, ` ${a.text} (${a.count}명)`);
        })));
    } else if (res) body.innerHTML = resultHtml({ ...poll, result: res });   // resultHtml 이 글을 모두 이스케이프한다
    qbox.replaceChildren(
      h('div', { class: 'row-between' }, h('h2', {}, poll.question), h('span', { class: 'live-tag' }, poll.shown ? '결과 공개함' : poll.status === 'open' ? '답 받는 중' : '마감')),
      body,
      poll.shown ? '' : h('div', { class: 'row' },
        poll.status === 'open' ? h('button', { class: 'btn-plain', type: 'button', onclick: act(() => api.pollClose(lid, pid), '답을 그만 받아요.') }, '그만 받기') : '',
        h('button', { class: 'btn-primary', type: 'button', onclick: act(() => api.pollReveal(lid, pid, [...picked]), '학생 화면에 결과를 보여 줬어요.') }, '결과 보여 주기')));
  }

  // ---- 질문 만들기(투표, OX, 짧은 답). 채점 퀴즈는 초기 앱 밖 ----
  // now: 바로 띄우기. onMade({ qid, text, now }) 에서 수업 내용에 넣고 띄우는 일은 부른 쪽(runbar.js)이 한다
  function form(el, { now = false, onMade }) {
    const text = h('input', { class: 'poll-input', type: 'text', maxlength: '80', placeholder: '예: 오늘 배운 것 중 가장 어려운 것은?', 'aria-label': '질문' });
    const kind = h('select', { 'aria-label': '답하는 방법' },
      h('option', { value: 'choice' }, '보기 고르기'), h('option', { value: 'ox' }, 'O, X'), h('option', { value: 'short' }, '짧은 글'));
    const opts = h('input', { class: 'poll-input', type: 'text', placeholder: '보기를 쉼표로 나눠 적어요(2~6개). 예: 사과, 배, 귤', 'aria-label': '보기' });
    const optRow = h('label', { class: 'field' }, '보기', opts);
    kind.addEventListener('change', () => { optRow.hidden = kind.value !== 'choice'; });
    const save = h('button', { class: 'btn-primary', type: 'button' }, now ? '지금 띄우기' : '순서에 넣기');
    save.addEventListener('click', async () => {
      clearFieldError(text);
      const q = text.value.trim();
      if (!q) return fieldError(text, '질문을 적어 주세요.');
      const options = kind.value === 'choice' ? opts.value.split(',').map(x => x.trim()).filter(Boolean) : [];
      if (kind.value === 'choice' && (options.length < 2 || options.length > 6)) return fieldError(opts, '보기는 2개에서 6개까지 적어요.');
      save.disabled = true;
      try {
        const d = await api.draft(lid, { kind: kind.value, text: q, options });
        await onMade({ qid: d.qid, text: q, now });
      } catch (e) { toast(errText(e)); save.disabled = false; }
    });
    optRow.hidden = false;
    el.replaceChildren(h('label', { class: 'field' }, '질문', text), h('label', { class: 'field' }, '답하는 방법', kind), optRow, h('div', { class: 'row' }, save));
    text.focus();
  }

  return { update, form, destroy: stopQuestion };
}
