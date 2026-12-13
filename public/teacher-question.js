// 선생님 질문 화면: 질문 만들기 양식(form)과 지금 띄운 질문의 답 모으기, 마감, 결과 공개(update 로 수업 문서를 받는다).
//   const q = mountTeacherQuestion(box, { lid, api });  q.update(lesson);  q.form(el, { now, onMade });  q.destroy();
import { h, toast, errText, fieldError, clearFieldError } from './ui.js';
import { resultHtml } from './polls.js';

const KIND_BUTTONS = [['choice', '보기 고르기'], ['ox', 'O, X'], ['short', '짧은 글']];
const OPT_MIN = 2, OPT_MAX = 6;
// 빠른 질문: 글을 적지 않고 한 번 눌러 띄운다
const QUICK = [
  { label: '이해했나요?', sub: 'O, X', kind: 'ox', text: '이해했나요?' },
  { label: '다 했나요?', sub: 'O, X', kind: 'ox', text: '다 했나요?' },
  { label: '말로 묻기', sub: 'O, X', kind: 'ox', text: '선생님 말을 듣고 골라요' },
  { label: '번호 고르기', sub: '1번에서 5번', kind: 'choice', text: '번호를 골라요', options: ['1', '2', '3', '4', '5'] },
  { label: '오늘 얼마나 알았나요?', sub: '보기 고르기', kind: 'choice', text: '오늘 얼마나 알았나요?', options: ['많이 알았어요', '조금 알았어요', '아직 잘 모르겠어요'] },
  { label: '알게 된 것 한 줄', sub: '한 줄 적기', kind: 'short', text: '오늘 알게 된 것을 한 줄로 적어 봐요.' }
];
const RECENT_MAX = 3;

// 이미 출제한 교사 질문만 다시 쓴다. 답과 회차 id는 새 초안에 넘기지 않는다.
const sameAsk = (a, b) => a.kind === b.kind && String(a.question).trim() === String(b.question).trim()
  && (a.kind !== 'choice' || JSON.stringify(a.options || []) === JSON.stringify(b.options || []));
export function recentQuestionDrafts(drafts, limit = RECENT_MAX) {
  return (drafts || [])
    .filter(d => d?.pid && KIND_BUTTONS.some(([kind]) => kind === d.kind) && String(d.question || '').trim())
    .sort((a, b) => Number(b.publishedAt || b.createdAt || b.updatedAt || 0) - Number(a.publishedAt || a.createdAt || a.updatedAt || 0))
    .filter((d, i, all) => all.findIndex(x => sameAsk(x, d)) === i && !QUICK.some(q => sameAsk({ kind: q.kind, question: q.text, options: q.options }, d)))   // 같은 질문은 한 번만, 위에 있는 빠른 질문은 빼고
    .slice(0, Math.max(0, Math.min(RECENT_MAX, Number(limit) || RECENT_MAX)))
    .map(d => ({ qid: d.qid, kind: d.kind, question: d.question, options: Array.isArray(d.options) ? [...d.options] : [] }));
}

export function mountTeacherQuestion(qbox, { lid, api, onPlan = () => {} }) {
  // ---- 지금 질문: 답 모으기, 마감, 결과 공개(교사만 보는 판) ----
  let qpid = '', qoff = null, qtimer = null, poll = null, tally = null, ui = null, lessonNow = null;
  const picked = new Set();   // 짧은 답에서 공개할 것
  // 답을 낸 번호를 좌석표(lesson.js)에 알린다
  const tell = nos => window.dispatchEvent(new CustomEvent('class:answered', { detail: nos || [] }));
  function stopQuestion() {
    tell([]);
    clearInterval(qtimer); qtimer = null;
    try { qoff?.(); } catch { /* 무시 */ }
    qoff = null; qpid = ''; poll = null; tally = null; ui = null; picked.clear();
    qbox.hidden = true; qbox.replaceChildren();
  }
  function update(lesson) {
    lessonNow = lesson;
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
    try { const t = await api.pollTally(lid, pid); if (pid === qpid) { tally = t; drawQuestion(); tell(t.nos); } } catch { /* 다음 번에 다시 */ }
  }
  function readLesson() {
    return new Promise((resolve, reject) => {
      let off = null, settled = false;
      api.watchDoc(`class_lessons/${lid}`, value => {
        if (settled || !value) return;
        settled = true; resolve(value); off?.();
      }, error => {
        if (settled) return;
        settled = true; reject(error || new Error('수업 진행을 확인하지 못했어요.'));
      }).then(stop => { off = stop; if (settled) stop?.(); }, reject);
    });
  }
  async function repeatQuestion() {
    const old = poll;
    if (!old?.qid || !lessonNow?.step?.id) throw new Error('같은 질문을 다시 준비하지 못했어요.');
    const current = await api.planGet(lid);
    const item = current.plan.items.find(x => x.kind === 'question' && x.qid === old.qid);
    if (!item) throw new Error('질문 순서를 찾지 못했어요.');
    const made = await api.draft(lid, { kind: old.kind, text: old.question, options: old.options || [] });
    const add = baseVer => api.planEdit(lid, { op: 'add_question', qid: made.qid, after: item.id, baseVer });
    let added;
    try { added = await add(current.plan.ver); }
    catch (e) {
      // 순서에는 들어갔는데 답만 못 받았을 수 있다. 다시 읽어 확인하고, 들어가지 않은 것이 분명할 때만 초안을 지운다
      // (들어간 초안을 지우면 그 질문을 다시는 낼 수 없다, 아스트라 R3-5). 읽지 못하면 그대로 둔다
      const now = await api.planGet(lid).catch(() => null);
      if (now?.plan.items.some(x => x.kind === 'question' && x.qid === made.qid)) added = now;
      else {
        if (now && e.code !== 'network') await api.teacherCall('POST', `/lessons/${encodeURIComponent(lid)}/drafts`, { op: 'delete', qid: made.qid }).catch(() => {});
        throw e;
      }
    }
    onPlan(added.plan, made.qid, old.question);
    const repeated = added.plan.items.find(x => x.kind === 'question' && x.qid === made.qid);
    if (!repeated) throw new Error('새 질문을 순서에 넣지 못했어요.');
    const freshLesson = await readLesson();
    if (freshLesson.step?.id !== lessonNow.step?.id) throw new Error('수업 화면이 바뀌었어요. 다시 확인해 주세요.');
    const result = await api.step(lid, repeated.id, Number(freshLesson.stepVer) || 0);
    if (result.step?.qid !== made.qid) throw new Error('새 질문으로 바뀌지 않았어요. 다시 눌러 주세요.');
    return true;
  }
  // 판은 질문마다 한 번만 만들고 바뀐 곳만 고친다(3초마다 단추를 새로 만들면 누르던 것과 초점이 사라진다)
  function buildQuestion() {
    const pid = qpid;
    const act = (btn, fn, msg) => btn.addEventListener('click', async () => {
      btn.disabled = true;
      try { await fn(); toast(msg); } catch (e) { toast(errText(e)); }
      btn.disabled = false;
    });
    const u = {
      pid, open: false, rows: new Map(), html: '',
      count: h('strong', { class: 'qt-count' }),
      state: h('span', { class: 'live-tag' }),
      // 선생님 화면을 TV 에 비추는 교실이 많아, 공개 전 막대는 눌러야 보인다
      peek: h('button', { class: 'btn-plain', type: 'button', 'aria-expanded': 'false' }),
      stop: h('button', { class: 'btn-plain', type: 'button' }, '그만 받기'),
      repeat: h('button', { class: 'btn-primary', type: 'button' }, '같은 질문 다시 묻기'),
      reveal: h('button', { class: 'btn-primary', type: 'button' }, '결과 보여 주기'),
      hint: h('p', { class: 'qt-hint' }, '학생에게 보여 줄 답을 골라요. 고르지 않으면 답한 수만 보여요.'),
      picks: h('div', { class: 'run-picks' }),
      bars: h('div', { class: 'run-tally' })
    };
    u.peek.addEventListener('click', () => { u.open = !u.open; drawQuestion(); });
    act(u.stop, () => api.pollClose(lid, pid), '답을 그만 받아요.');
    act(u.repeat, repeatQuestion, '같은 질문을 다시 냈어요.');
    act(u.reveal, () => api.pollReveal(lid, pid, [...picked]), '학생 화면에 결과를 보여 줬어요.');
    qbox.replaceChildren(
      h('div', { class: 'qt-head' }, h('h2', { class: 'qt-title' }, poll.question), u.count, u.state, u.peek, u.stop, u.repeat, u.reveal),
      u.hint, u.picks, u.bars);
    return u;
  }
  function drawQuestion() {
    if (!poll) return;
    if (ui?.pid !== qpid) ui = buildQuestion();
    const u = ui, shown = !!poll.shown, short = poll.kind === 'short', res = shown ? poll.result : tally;
    const set = (el, t) => { if (el.textContent !== t) el.textContent = t; };
    const unsure = Number(res?.unsure) || 0;
    set(u.count, unsure ? `${Math.max(0, (Number(res?.total) || 0) - unsure)}명 답함, ${unsure}명 잘 모르겠어요` : `${res?.total || 0}명 답함`);
    set(u.state, shown ? '학생도 결과를 봐요' : '그만 받음');
    u.state.hidden = !shown && poll.status === 'open';
    u.stop.hidden = shown || poll.status !== 'open';
    u.repeat.hidden = poll.status === 'open';
    u.reveal.hidden = shown;
    u.peek.hidden = shown || short;
    set(u.peek, u.open ? '답 접기' : '답 미리 보기');
    u.peek.setAttribute('aria-expanded', String(u.open));
    const picking = short && !shown;
    u.hint.hidden = u.picks.hidden = !picking || !tally?.answers?.length;
    if (picking) for (const a of tally?.answers || []) {
      let n = u.rows.get(a.text);
      if (!n) {
        const c = h('input', { type: 'checkbox' });
        c.addEventListener('change', () => { if (c.checked) picked.add(a.text); else picked.delete(a.text); });
        n = h('b', {});
        u.rows.set(a.text, n);
        u.picks.append(h('label', { class: 'check' }, c, h('span', {}, a.text), n));
      }
      set(n, `${a.count}명`);
    }
    u.bars.hidden = !res || !(shown || (u.open && !short));
    const html = u.bars.hidden ? '' : resultHtml({ ...poll, result: res }, { total: false });   // resultHtml 이 글을 모두 이스케이프한다
    if (html !== u.html) u.bars.innerHTML = u.html = html;
  }

  // ---- 질문 만들기(투표, OX, 짧은 답). 채점 퀴즈는 초기 앱 밖 ----
  // now: 바로 띄우기. onMade({ qid, text, now }) 에서 수업 내용에 넣고 띄우는 일은 부른 쪽(runbar.js)이 한다
  function form(el, { now = false, onMade }) {
    let kind = 'choice';
    const enter = (input, fn) => input.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;   // 한글 조합 중 Enter 는 글자 확정
      e.preventDefault(); fn();
    });
    const save = h('button', { class: 'btn-primary', type: 'button' }, h('span', {}, now ? '지금 띄우기' : '순서에 넣기'));
    const text = h('input', { class: 'poll-input', type: 'text', maxlength: '80', autocomplete: 'off', placeholder: '예: 가장 어려운 것은?', 'aria-label': '질문' });
    enter(text, () => (kind === 'choice' ? opts[0] : save).focus());

    // 보기: 칸 하나에 하나씩. 빈 칸은 세지 않으므로 지우는 단추가 따로 없다
    const opts = [];
    const more = h('button', { class: 'btn-plain', type: 'button', onclick: () => addOpt().focus() }, '+ 보기 더하기');
    const optBox = h('div', { class: 'qf-opts', role: 'group', 'aria-label': '보기' }, more);
    function addOpt() {
      const n = opts.length + 1;
      const input = h('input', { class: 'poll-input', type: 'text', maxlength: '40', autocomplete: 'off', placeholder: `보기 ${n}`, 'aria-label': `보기 ${n}` });
      enter(input, () => {
        if (opts[n]) opts[n].focus();
        else if (input.value.trim() && n < OPT_MAX) addOpt().focus();
        else save.focus();
      });
      opts.push(input); more.before(h('div', { class: 'qf-opt' }, input));
      more.hidden = opts.length >= OPT_MAX;
      return input;
    }
    while (opts.length < OPT_MIN) addOpt();

    const kinds = KIND_BUTTONS.map(([k, name]) => h('button', { class: 'qf-kind', type: 'button', 'data-kind': k, onclick: () => setKind(k) }, name));
    const setKind = k => {
      kind = k;
      for (const b of kinds) b.setAttribute('aria-pressed', String(b.dataset.kind === k));
      optBox.hidden = k !== 'choice';
    };
    setKind(kind);
    for (const i of opts) i.addEventListener('input', () => opts.forEach(clearFieldError));   // 고치기 시작하면 오류 글을 치운다
    text.addEventListener('input', () => clearFieldError(text));

    // 보내는 동안 양식의 단추를 모두 잠가 두 번 띄우지 않는다
    async function send(btn, q) {
      const all = [...el.querySelectorAll('button')], name = btn.firstElementChild, label = name.textContent;
      all.forEach(b => { b.disabled = true; }); name.textContent = now ? '띄우는 중…' : '넣는 중…';
      try {
        const d = await api.draft(lid, q);
        await onMade({ qid: d.qid, text: q.text, now });
      } catch (e) { toast(errText(e)); all.forEach(b => { b.disabled = false; }); name.textContent = label; }
    }
    save.addEventListener('click', () => {
      [text, ...opts].forEach(clearFieldError);
      const q = text.value.trim();
      if (!q) return fieldError(text, '질문을 적어 주세요.');
      const options = kind === 'choice' ? opts.map(o => o.value.trim()).filter(Boolean) : [];
      if (kind === 'choice' && options.length < OPT_MIN) return fieldError(opts.find(o => !o.value.trim()), '보기를 2개 이상 적어 주세요.');
      const twice = kind === 'choice' && opts.find((o, i) => o.value.trim() && opts.findIndex(x => x.value.trim() === o.value.trim()) !== i);
      if (twice) return fieldError(twice, '같은 보기가 두 번 있어요.');
      send(save, { kind, text: q, options });
    });

    const quick = QUICK.map(x => {
      const b = h('button', { class: 'qf-quick', type: 'button' }, h('span', {}, x.label), h('span', { class: 'qf-sub' }, x.sub));
      b.addEventListener('click', () => send(b, { kind: x.kind, text: x.text, options: x.options || [] }));
      return b;
    });
    const recentBox = h('div', { class: 'qf-recent', role: 'group', 'aria-label': '최근 질문 다시 쓰기', hidden: true });
    el.replaceChildren(h('div', { class: 'qf' },
      h('div', { class: 'qf-row', role: 'group', 'aria-label': '빠른 질문' }, h('span', { class: 'qf-name' }, now ? '누르면 바로 떠요' : '누르면 들어가요'), quick),
      h('div', { class: 'qf-row' }, h('span', { class: 'qf-name', 'aria-hidden': 'true' }, '직접 적기'), h('div', { class: 'qf-text' }, text)),
      h('div', { class: 'qf-row', role: 'group', 'aria-label': '답하는 방법' }, h('span', { class: 'qf-name' }, '답하는 방법'), kinds),
      optBox,
      recentBox,   // 늦게 불려 온다. 누르면 바로 나가는 빠른 질문을 밀지 않게 아래에 둔다
      h('div', { class: 'qf-end' }, save)));
    api.drafts(lid).then(({ drafts = [] } = {}) => {
      const recent = recentQuestionDrafts(drafts);
      if (!recent.length || !recentBox.isConnected) return;
      recentBox.hidden = false;
      recentBox.replaceChildren(h('span', { class: 'qf-name' }, '최근 질문'), ...recent.map(d => {
        const b = h('button', { class: 'qf-quick qf-recent-item', type: 'button', title: d.question },
          h('span', {}, d.question), h('span', { class: 'qf-sub' }, '다시 쓰기'));
        b.addEventListener('click', () => send(b, { kind: d.kind, text: d.question, options: d.options }));
        return b;
      }));
    }).catch(e => { if (!now && recentBox.isConnected) toast(errText(e)); });
    if (window.matchMedia?.('(pointer: fine)').matches) text.focus();   // 태블릿에서는 화면 자판이 빠른 질문을 가리지 않게
  }

  return { update, form, destroy: stopQuestion };
}
