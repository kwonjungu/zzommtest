// 퀴즈 게임 선생님 큰 화면(교실 TV). 고르기 → 하는 중 → 결과. 선생님은 시작, 시간, 멈춤, 끝만 누른다.
//   import { mountGameHost } from './game-host.js';
//   const g = mountGameHost(el, { lid, api, onEnd, items, title });   // g.destroy()
//     api    public/api.js 모듈(teacherCall, watchDoc)
//     items  [{ question, options[2~4], answer, why? }]. 주면 새 판을 연다. 안 주면 지금 열려 있는 판을 보여 준다
//     onEnd  결과 화면에서 "수업으로"를 누르면 부른다
// 새 게임 더하기: 화면 모듈 하나(game-boat.js 와 같은 모양)를 만들고 GAMES 에 넣는다. game-play.js 도 같은 목록을 쓴다.
import { esc, ART, TEAMS, EVENTS, teamTag, makeSound, soundIcon, move, confetti, clock } from './game-kit.js';
import boat from './game-boat.js';
import land from './game-land.js';

export const GAMES = { boat, land };
const TIMES = [4, 6, 8, 10];

export function mountGameHost(el, { lid, api, onEnd, items = null, title = '' }) {
    const base = `/lessons/${encodeURIComponent(lid)}/games`, sfx = makeSound(localStorage.getItem('game_sound') !== 'off'), offs = [];
    let game = null, board = null, scene = null, view = '', dead = false, skew = 0, boardAt = 0, ticking = false, evId = null, pastId = null, hits = 0, lastSec = -1, opening = false, myGid = null;
    const pickd = { kind: 'boat', mode: 'solo', teams: 2, minutes: 6 };
    const root = document.createElement('div'); root.className = 'gh'; el.replaceChildren(root);
    // 놓인 자리(수업 화면의 가득 찬 시트, 점검 페이지)에 맞춰 높이를 정한다: 아래가 잘리거나 넘치지 않게(감사 D4)
    const fit = () => {
        const dlg = root.closest('dialog'), pad = dlg ? parseFloat(getComputedStyle(dlg).paddingBottom) || 0 : 0;
        root.style.height = Math.max(360, Math.floor(innerHeight - root.getBoundingClientRect().top - pad)) + 'px';
    };
    addEventListener('resize', fit); requestAnimationFrame(fit);
    const post = (path, body = {}) => api.teacherCall('POST', base + path, body);
    const now = () => Date.now() + skew;
    const msg = e => e?.message || '잠시 뒤 다시 눌러 주세요.';

    // ---- 고르기 ----
    function drawReady() {
        view = 'ready';
        root.innerHTML = `<div class="gh-setup"><h1>어떤 게임을 할까요?</h1>
            <div class="gh-cards" role="radiogroup" aria-label="게임">${Object.values(GAMES).map(g => `<button type="button" role="radio" class="gh-card" data-kind="${g.id}"><img src="${ART}${g.art}" alt=""><b>${g.name}</b><span>${g.rule}</span></button>`).join('')}</div>
            <div class="gh-opts"><div class="gh-seg" role="radiogroup" aria-label="나누기">${[['solo', 0, '개인전'], ['team', 2, '2팀'], ['team', 3, '3팀'], ['team', 4, '4팀']].map(([m, t, n]) => `<button type="button" role="radio" data-mode="${m}" data-teams="${t}">${n}</button>`).join('')}</div>
            <div class="gh-seg" role="radiogroup" aria-label="시간">${TIMES.map(t => `<button type="button" role="radio" data-min="${t}">${t}분</button>`).join('')}</div>
            <button type="button" class="gh-start" data-op="start">시작</button></div>
            <p class="gh-goal"></p><div class="gh-crew"><b class="gh-count"></b><div class="gh-nicks"></div></div><p class="gh-err" role="alert"></p></div>`;
        paintReady(); paintCrew();
    }
    function paintReady() {
        const set = (sel, on) => root.querySelectorAll(sel).forEach(b => b.setAttribute('aria-checked', String(on(b))));
        set('[data-kind]', b => b.dataset.kind === pickd.kind);
        set('[data-mode]', b => b.dataset.mode === pickd.mode && (pickd.mode === 'solo' || Number(b.dataset.teams) === pickd.teams));
        set('[data-min]', b => Number(b.dataset.min) === pickd.minutes);
        root.querySelector('.gh-goal').textContent = GAMES[pickd.kind].goal[pickd.mode];
    }
    function paintCrew() {
        const n = board?.count || 0;
        root.querySelector('.gh-count').textContent = n ? `${n}명이 들어왔어요` : '학생을 기다려요';
        const html = (board?.crew || []).slice(-24).map(x => `<span>${esc(x)}</span>`).join(''), box = root.querySelector('.gh-nicks');
        if (box.dataset.h !== html) { box.dataset.h = html; box.innerHTML = html; }   // 같은 명단을 다시 그리면 나타나는 움직임이 계속 되풀이된다
        root.querySelector('.gh-start').disabled = !n;
    }

    // ---- 하는 중 ----
    const call = []; let calling = false;
    function say(a, b = '', { img = '', party = false } = {}) { call.push([a, b, img, party]); if (call.length > 3) call.splice(1, 1); if (!calling) nextCall(); }
    async function nextCall() {
        const c = call.shift(), box = root.querySelector('.gh-say'); if (!c || !box || dead) { calling = false; return; }
        calling = true;
        box.innerHTML = `<div>${c[2] ? `<img src="${ART}${c[2]}" alt="">` : ''}<b>${esc(c[0])}</b>${c[1] ? `<span>${esc(c[1])}</span>` : ''}</div>`; box.hidden = false;
        if (c[3]) confetti(root.querySelector('.gh-scene'), 50);
        await move(box.firstElementChild, [{ transform: 'scale(.6)', opacity: 0 }, { transform: 'scale(1.05)', opacity: 1, offset: .6 }, { transform: 'scale(1)' }], { duration: 380 });
        await new Promise(r => setTimeout(r, 1700));
        if (dead) return;
        box.hidden = true; nextCall();
    }
    function drawRun() {
        view = 'run'; evId = game.ev?.id ?? null; pastId = game.past?.id ?? null; hits = 0; calling = false; call.length = 0;
        const g = GAMES[game.kind], team = game.mode === 'team';
        root.innerHTML = `<div class="gh-run"><div class="gh-scene"><div class="gh-world"></div><div class="gh-boss" hidden><img src="${ART}boss.svg" alt="먹구름"><div class="gh-hp"><i></i></div><b></b></div><div class="gh-chip" hidden></div><div class="gh-say" role="status" hidden></div><div class="gh-pause" hidden><b>잠깐 멈췄어요</b></div></div>
            <aside class="gh-side"><div class="gh-time" role="timer"></div><h2>${team ? '팀 점수' : '앞서가는 친구들'}</h2><ol class="gh-rank"></ol><p class="gh-ok"></p>
            <div class="gh-ctl"><button type="button" data-op="pause">멈춤</button><button type="button" data-op="add">1분 더</button><button type="button" data-op="end">끝내기</button><button type="button" data-op="sound" aria-label="소리"></button></div></aside></div>`;
        scene = g.host(root.querySelector('.gh-world'), { sfx, say });
        paintSound();
        if (board) onBoard();
        say(g.goal[game.mode], g.rule);
    }
    const paintSound = () => { const b = root.querySelector('[data-op=sound]'); if (b) { b.innerHTML = soundIcon(sfx.on); b.setAttribute('aria-pressed', String(sfx.on)); b.setAttribute('aria-label', sfx.on ? '소리 끄기' : '소리 켜기'); } };
    const rows = new Map();
    function paintRank() {
        const ol = root.querySelector('.gh-rank'); if (!ol) return;
        const g = GAMES[game.kind], team = game.mode === 'team';
        const list = team ? board.lanes.map((v, i) => ({ key: 't' + i, v, html: teamTag(i, 28), txt: g.lane(v) })).sort((a, b) => b.v - a.v)
            : (board.top || []).map(t => ({ key: 'p' + t.nick, html: `<span class="gh-nick">${esc(t.nick)}</span>`, txt: `${t.sc}${g.unit}` }));
        const left = new Set(rows.keys());
        list.forEach((x, i) => {
            let li = rows.get(x.key);
            if (!li || !li.isConnected) { li = document.createElement('li'); li.innerHTML = `<i></i>${x.html}<b></b>`; li.style.setProperty('--y', i); ol.appendChild(li); rows.set(x.key, li); move(li, [{ opacity: 0 }, { opacity: 1 }], { duration: 300 }); }
            left.delete(x.key); li.style.setProperty('--y', i); li.firstElementChild.textContent = i + 1;
            const b = li.lastElementChild; if (b.textContent !== x.txt) { b.textContent = x.txt; move(b, [{ transform: 'scale(1.25)' }, { transform: 'scale(1)' }], { duration: 300 }); }
        });
        for (const k of left) { rows.get(k).remove(); rows.delete(k); }
        // 아직 점수가 없으면 빈 칸 대신 안내(방울배는 띄워야 점수가 생긴다, 감사 D4)
        ol.dataset.empty = list.length ? '' : game.kind === 'boat' ? '방울을 띄우면 여기에 나와요' : '곧 여기에 나와요';
        root.querySelector('.gh-ok').textContent = board.ok ? `우리 반이 맞힌 문제 ${board.ok}개` : '';
    }
    function paintEvent() {
        const ev = game.ev, boss = root.querySelector('.gh-boss'), chip = root.querySelector('.gh-chip'), names = { ...EVENTS, ...GAMES[game.kind].events };
        if ((ev?.id ?? null) !== evId) {
            evId = ev?.id ?? null;
            if (ev) { hits = 0; say(names[ev.k].name, names[ev.k].sub, { img: names[ev.k].img || 'jjumi-joy.svg' }); sfx.play(ev.k === 'boss' ? 'boss' : 'event'); }
        }
        if ((game.past?.id ?? null) !== pastId) {
            pastId = game.past?.id ?? null; const n = names[game.past?.k];
            if (n) { const win = game.past.k === 'bossWin'; say(n.name, n.sub, { img: n.img || '', party: win }); if (win) sfx.play('event'); }
        }
        boss.hidden = ev?.k !== 'boss'; chip.hidden = !ev || ev.k === 'boss';
        if (ev && ev.k !== 'boss') chip.dataset.name = names[ev.k].name;
        root.querySelector('.gh-run').dataset.ev = ev?.k || '';
    }
    function onBoard() {
        if (view === 'ready') return paintCrew();
        if (view !== 'run' || !board.lanes) return;
        scene.update(board, game); paintRank();
        if (game.ev?.k === 'boss') {
            const need = game.ev.need, box = root.querySelector('.gh-boss'), h = Math.min(need, board.hits);
            box.querySelector('.gh-hp i').style.transform = `scaleX(${1 - h / need})`; box.querySelector('b').textContent = need - h > 0 ? `${need - h}문제 더!` : '거의 다 됐어요!';
            if (h > hits) { sfx.play('hit'); move(box.querySelector('img'), [{ transform: 'translateX(0)' }, { transform: 'translateX(-14px) rotate(-5deg)' }, { transform: 'translateX(12px) rotate(4deg)' }, { transform: 'translateX(0)' }], { duration: 360 }); }
            hits = h;
        }
    }

    // ---- 결과 ----
    function drawEnd() {
        view = 'end'; scene?.destroy(); scene = null; rows.clear();
        const r = game.result, g = GAMES[game.kind];
        if (!r || !g) { root.innerHTML = '<div class="gh-setup"><h1>게임을 끝냈어요</h1><button type="button" class="gh-start" data-op="back">수업으로</button></div>'; return; }
        const team = game.mode === 'team', head = team ? (r.win.length > 1 ? r.win.map(i => TEAMS[i].name).join(', ') + ' 함께 1등!' : `${TEAMS[r.win[0]].name}이 이겼어요!`) : g.endText(r);
        const order = [1, 0, 2];   // 시상대: 2등, 1등, 3등
        const podium = team ? `<div class="gh-teams">${r.lanes.map((v, i) => `<div class="${r.win.includes(i) ? 'win' : ''}" style="--t:${TEAMS[i].c};--ti:${TEAMS[i].ink}"><img src="${ART}${TEAMS[i].flag}" alt=""><b>${TEAMS[i].name}</b><span>${g.lane(v)}</span></div>`).join('')}</div>`
            : `<div class="gh-podium">${order.map(i => r.top[i] ? `<div class="p${i + 1}"><img src="${ART}medal-${i + 1}.svg" alt="${i + 1}등"><b>${esc(r.top[i].nick)}</b><span>${r.top[i].sc}${g.unit}</span><i>${i + 1}</i></div>` : '<div></div>').join('')}</div>`;
        const hard = (game.review || []).filter(q => q.rate >= 0 && q.rate < 80).slice(0, 3);
        root.innerHTML = `<div class="gh-end"><div class="gh-endtop"><img src="${ART}jjumi-joy.svg" alt=""><h1>${esc(head)}</h1><p>${r.count}명이 함께 ${r.ok}문제를 맞혔어요</p></div>${podium}
            <div class="gh-review${hard.length ? '' : ' none'}"><h2>${hard.length ? '다시 보면 좋은 문제' : '거의 모든 문제를 잘 맞혔어요'}</h2>${hard.map(q => `<div><p>${esc(q.question)}</p><b>정답 ${esc(q.options[q.answer])}</b>${q.why ? `<span>${esc(q.why)}</span>` : ''}</div>`).join('')}</div>
            <div class="gh-endbtn"><button type="button" class="gh-ghost" data-op="again">한 판 더</button><button type="button" class="gh-start" data-op="back">수업으로</button></div><p class="gh-err" role="alert"></p></div>`;
        sfx.play('end'); confetti(root, 90);
    }

    // ---- 구독과 시계 ----
    function onGame(g) {
        if (dead) return;
        if (myGid && g?.gid !== myGid) return;   // 새 판을 연 직후, 앞 판 문서가 먼저 온 경우
        const before = game; game = g;
        if (!g) { if (!items) root.innerHTML = '<div class="gh-setup"><h1>열린 게임이 없어요</h1><p class="gh-goal">문제를 먼저 골라 주세요.</p></div>'; return; }
        if (before?.gid !== g.gid) { board = board?.gid === g.gid ? board : null; view = ''; rows.clear(); }
        if (g.status === 'ready') { if (view !== 'ready') drawReady(); }
        else if (g.status === 'end') { if (view !== 'end') drawEnd(); }
        else {
            if (view !== 'run') { scene?.destroy(); drawRun(); }
            paintEvent();
            const p = g.status === 'pause'; root.querySelector('.gh-pause').hidden = !p;
            const b = root.querySelector('[data-op=pause],[data-op=resume]'); b.dataset.op = p ? 'resume' : 'pause'; b.textContent = p ? '계속' : '멈춤';
        }
        step();
    }
    const tick = async () => {
        if (ticking || !game || dead) return; ticking = true;
        try { const t0 = Date.now(), r = await post(`/${game.gid}/tick`); skew = r.now - (t0 + Date.now()) / 2; } catch { /* 다음에 다시 */ }
        ticking = false;
    };
    function step() {
        if (!game || dead) return;
        const quiet = Date.now() - boardAt;
        if (game.status === 'run') {
            const left = game.endAt - now(), s = Math.ceil(left / 1000), box = root.querySelector('.gh-time');
            if (box) { box.textContent = clock(left); box.classList.toggle('last', left <= 60000); }
            if (s !== lastSec && s <= 5 && s > 0) sfx.play('tick'); lastSec = s;
            const chip = root.querySelector('.gh-chip'); if (chip && !chip.hidden && game.ev) chip.textContent = game.ev.k === 'final' ? chip.dataset.name + ' 두 배' : `${chip.dataset.name} ${Math.max(0, Math.ceil((game.ev.until - now()) / 1000))}초`;
            if (left <= 0 || quiet > 2600) tick();
        } else if (game.status === 'pause') { const box = root.querySelector('.gh-time'); if (box) box.textContent = clock(game.left); }
        else if (game.status === 'ready' && quiet > 2600 && quiet < 12000) tick();   // 마지막에 들어온 학생까지 보이게
    }
    const beat = setInterval(step, 500);

    async function open(body) {
        if (opening) return; opening = true;
        try { const r = await post('', body); myGid = r.gid; const g = game; game = null; if (g?.gid === r.gid) onGame(g); }
        catch (e) { const p = root.querySelector('.gh-err'); if (p) p.textContent = msg(e); else root.innerHTML = `<div class="gh-setup"><h1>게임을 열지 못했어요</h1><p class="gh-err" role="alert">${esc(msg(e))}</p></div>`; }
        opening = false;
    }
    root.addEventListener('click', async e => {
        const b = e.target.closest('button'); if (!b || b.disabled) return;
        const d = b.dataset;
        if (d.kind) { const same = pickd.kind === d.kind; pickd.kind = d.kind; if (!same) { pickd.mode = GAMES[d.kind].mode; pickd.teams = 2; } sfx.play('tap'); return paintReady(); }
        if (d.mode) { pickd.mode = d.mode; if (Number(d.teams)) pickd.teams = Number(d.teams); sfx.play('tap'); return paintReady(); }
        if (d.min) { pickd.minutes = Number(d.min); sfx.play('tap'); return paintReady(); }
        if (d.op === 'sound') { sfx.set(!sfx.on); try { localStorage.setItem('game_sound', sfx.on ? 'on' : 'off'); } catch { /* 저장 못 해도 된다 */ } paintSound(); return sfx.play('tap'); }
        if (d.op === 'back') return onEnd?.();
        if (d.op === 'again') return open({ from: game.gid });
        if (d.op === 'end' && !d.sure) { d.sure = '1'; b.textContent = '정말 끝내기'; setTimeout(() => { if (b.isConnected) { delete d.sure; b.textContent = '끝내기'; } }, 3000); return; }   // 잘못 눌러 끝나지 않게 두 번
        if (!d.op) return;
        b.disabled = true;
        try { await post(`/${game.gid}/control`, { op: d.op, ...(d.op === 'start' ? pickd : {}) }); sfx.play('event'); }
        catch (err) { const p = root.querySelector('.gh-err'); if (p) p.textContent = msg(err); else say(msg(err)); }
        if (b.isConnected) b.disabled = false;
    });
    const sub = (path, fn) => Promise.resolve(api.watchDoc(path, fn, () => {})).then(off => dead ? off?.() : offs.push(off), () => {});
    (async () => {
        if (items) await open({ items, title });
        if (dead) return;
        sub(`class_lessons/${lid}/quiz/game`, onGame);
        sub(`class_lessons/${lid}/quiz/board`, b => { if (dead || !b || (game && b.gid !== game.gid)) { if (b && !game) board = b; return; } board = b; boardAt = Date.now(); if (game) onBoard(); });
    })();
    return { destroy() { dead = true; clearInterval(beat); removeEventListener('resize', fit); offs.forEach(f => f?.()); scene?.destroy(); sfx.close(); root.remove(); } };
}
