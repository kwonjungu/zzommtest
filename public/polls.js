// 질문, 설문, 투표 화면 모듈(설계서 7-2). 빌드 없는 ES 모듈.
// 서버 부르기와 Firestore 구독은 바깥(lesson.js)이 맡고, 이 모듈은 그리기와 단추 동작만 한다.
//   ctx.call(method, path, body) : 교사 화면이면 교사 호출, 학생 화면이면 학생 호출(X-Class-Pass)을 넣어 준다. 응답 JSON 을 돌려주고 실패면 던진다
//   ctx.lid                      : 수업 id
// 화면 원칙(11-1): 누르는 것만 Action Blue, 그림자 없음, 학생 단추 56px 이상과 글씨 20px 이상. 색 이름은 style.css 변수(없으면 기본값).

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const KINDS = { choice: '선택형', ox: 'OX', short: '짧은 답' };
export const SHORT_MAX = 30;
const OX = ['O', 'X'];

// 공개된 결과를 막대로 그린다(공개 전에는 부르지 않는다)
export function resultHtml(poll) {
    const r = poll.result;
    if (!r) return '';
    if (poll.kind === 'short') {
        const rows = (r.answers || []).map(a => `<li class="poll-ans"><span>${esc(a.text)}</span><b>${a.count}</b></li>`).join('');
        return `<div class="poll-result"><p class="poll-total">${r.total}명 답함</p><ul class="poll-anslist">${rows || '<li>답이 없어요.</li>'}</ul></div>`;
    }
    const opts = poll.options || OX, max = Math.max(1, ...r.counts);
    const rows = opts.map((o, i) => {
        const n = r.counts[i] || 0, pct = r.total ? Math.round(n / r.total * 100) : 0;
        return `<li class="poll-bar"><span class="poll-opt">${esc(o)}</span><span class="poll-track"><span class="poll-fill" style="width:${Math.round(n / max * 100)}%"></span></span><b>${n}명 (${pct}%)</b></li>`;
    }).join('');
    return `<div class="poll-result"><p class="poll-total">${r.total}명 답함</p><ul>${rows}</ul></div>`;
}

// 같은 요소에 다시 붙일 때(화면 재진입) 앞 붙임의 처리기를 떼어 중복 요청을 막는다
const MOUNTED = new WeakMap();
function claim(el) {
    MOUNTED.get(el)?.();
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    let alive = true;
    const off = () => { alive = false; ac?.abort(); if (MOUNTED.get(el) === off) MOUNTED.delete(el); };
    MOUNTED.set(el, off);
    return { opt: ac ? { signal: ac.signal } : undefined, off, alive: () => alive };
}

// 학생: 문항 하나. poll = Firestore 문서, pid = 문서 id. 돌려준 destroy() 로 떼어 낸다
export function mountStudentPoll(el, ctx, pid, poll) {
    const base = `/lessons/${encodeURIComponent(ctx.lid)}/polls/${encodeURIComponent(pid)}`;
    const life = claim(el);
    let state = { answered: false, sending: false, msg: '' };
    const draw = () => {
        if (!life.alive()) return;
        const head = `<p class="poll-kind">${esc(KINDS[poll.kind] || '')}</p><h3 class="poll-q">${esc(poll.question)}</h3>`;
        if (poll.shown) { el.innerHTML = head + resultHtml(poll) + (state.answered ? '<p class="poll-note">내 답을 냈어요.</p>' : ''); return; }
        if (poll.status !== 'open') { el.innerHTML = head + `<p class="poll-note">마감됐어요. 선생님이 결과를 보여 줄 때까지 기다려요.</p>`; return; }
        if (state.answered) { el.innerHTML = head + `<p class="poll-note" role="status">답을 냈어요. 선생님이 결과를 보여 줄 때까지 기다려요.</p>`; return; }
        let body;
        if (poll.kind === 'short') {
            body = `<form class="poll-short"><label class="sr-only" for="pa-${pid}">답</label>
<input id="pa-${pid}" class="poll-input" maxlength="${SHORT_MAX}" autocomplete="off" placeholder="${SHORT_MAX}자까지 적어요">
<button class="btn btn-primary poll-send" type="submit" ${state.sending ? 'disabled' : ''}>내기</button></form>`;
        } else {
            body = `<div class="poll-choices" role="group" aria-label="보기">${(poll.options || OX).map((o, i) =>
                `<button class="btn poll-choice" type="button" data-i="${i}" ${state.sending ? 'disabled' : ''}>${esc(o)}</button>`).join('')}</div>`;
        }
        el.innerHTML = head + body + (state.msg ? `<p class="poll-err" role="alert">${esc(state.msg)}</p>` : '');
    };
    const send = async body => {
        if (state.sending || state.answered || !life.alive()) return;   // 보내는 중 두 번 누름, 이미 낸 뒤 누름
        state.sending = true; state.msg = ''; draw();
        try { await ctx.call('POST', `${base}/answer`, body); state.answered = true; }
        catch (e) {
            if (e?.code === 'already_answered') state.answered = true;
            else state.msg = e?.message || '내지 못했어요. 다시 눌러 주세요.';
        }
        state.sending = false; draw();
    };
    el.addEventListener('click', e => { const b = e.target.closest('.poll-choice'); if (b) send({ choice: Number(b.dataset.i) }); }, life.opt);
    el.addEventListener('submit', e => {
        e.preventDefault();
        const v = el.querySelector('.poll-input')?.value.trim();
        if (!v) { state.msg = '답을 적어 주세요.'; draw(); return; }
        send({ text: v.slice(0, SHORT_MAX) });
    }, life.opt);
    // 새로 고침 뒤 내 답 되살리기(수업이 닫혔으면 서버가 409 로 막는다)
    ctx.call('GET', `${base}/mine`).then(m => { if (m?.answered) { state.answered = true; draw(); } }).catch(() => {});
    draw();
    return { update(next) { poll = next; draw(); }, destroy: life.off };
}

// 교사: 문항 만들기 양식과 문항 목록(구독 결과를 update 로 받는다)
export function mountTeacherPolls(el, ctx) {
    const life = claim(el);
    let busy = false;   // 같은 단추를 빨리 두 번 눌러도 요청은 한 번
    let polls = [];   // [{id, ...doc}] 최근 것이 위
    const tallies = new Map();
    let msg = '';
    const draw = () => {
        if (!life.alive()) return;
        const form = `<form class="poll-new"><fieldset><legend>새 문항</legend>
<label>종류 <select name="kind"><option value="choice">선택형</option><option value="ox">OX</option><option value="short">짧은 답(${SHORT_MAX}자)</option></select></label>
<label>질문 <input name="question" maxlength="80" required></label>
<label class="poll-optbox">보기(한 줄에 하나, 2~6개) <textarea name="options" rows="4"></textarea></label>
<button class="btn btn-primary" type="submit">묻기</button></fieldset></form>`;
        const list = polls.map(p => {
            const t = tallies.get(p.id);
            const live = !p.shown && t ? `<p class="poll-live">지금 ${t.total}명 답함(선생님만 보임)</p>` : '';
            const btns = p.shown ? '' : `<div class="poll-actions">
<button class="btn" type="button" data-act="tally" data-id="${p.id}">집계 보기</button>
${p.status === 'open' ? `<button class="btn" type="button" data-act="close" data-id="${p.id}">마감</button>` : ''}
<button class="btn btn-primary" type="button" data-act="reveal" data-id="${p.id}">결과 공개</button></div>`;
            return `<li class="poll-item"><p class="poll-kind">${esc(KINDS[p.kind])}, ${p.shown ? '공개됨' : p.status === 'open' ? '받는 중' : '마감'}</p>
<h3 class="poll-q">${esc(p.question)}</h3>${live}${p.shown ? resultHtml(p) : ''}${btns}</li>`;
        }).join('');
        el.innerHTML = form + (msg ? `<p class="poll-err" role="alert">${esc(msg)}</p>` : '') + `<ul class="poll-list">${list}</ul>`;
        const kindSel = el.querySelector('select[name=kind]'), box = el.querySelector('.poll-optbox');
        const sync = () => { box.hidden = kindSel.value !== 'choice'; };
        kindSel.addEventListener('change', sync); sync();
    };
    const base = `/lessons/${encodeURIComponent(ctx.lid)}/polls`;
    el.addEventListener('submit', async e => {
        e.preventDefault();
        if (busy) return;
        const f = new FormData(e.target), kind = f.get('kind');
        const body = { kind, question: String(f.get('question') || '').trim() };
        if (kind === 'choice') body.options = String(f.get('options') || '').split('\n').map(s => s.trim()).filter(Boolean);
        msg = ''; busy = true;
        try { await ctx.call('POST', base, body); e.target.reset(); }
        catch (err) { msg = err?.message || '문항을 만들지 못했어요.'; }
        busy = false; draw();
    }, life.opt);
    el.addEventListener('click', async e => {
        const b = e.target.closest('[data-act]'); if (!b || busy) return;
        const id = b.dataset.id, act = b.dataset.act;
        msg = ''; busy = true;
        try {
            if (act === 'tally') tallies.set(id, await ctx.call('GET', `${base}/${encodeURIComponent(id)}/tally`));
            else await ctx.call('POST', `${base}/${encodeURIComponent(id)}/${act}`, {});
        } catch (err) { msg = err?.message || '하지 못했어요.'; }
        busy = false; draw();
    }, life.opt);
    draw();
    return { update(list) { polls = [...list].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)); draw(); }, destroy: life.off };
}
