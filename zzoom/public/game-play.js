// 퀴즈 게임 학생 화면. 문제 → 고르기(게임마다 다름) → 다음 문제. 저마다 자기 빠르기로 한다.
//   import { mountGamePlay } from './game-play.js';
//   const g = mountGamePlay(el, { lid, gid, sid, no, api });   // g.destroy()
//     gid 는 class_lessons/{lid}/quiz/game 문서의 gid. 생략하면 그 문서를 보고 알아서 따라간다(한 판 더도 이어짐)
//     api 는 public/api.js 모듈(studentCall, watchDoc). sid 와 no 는 서버가 출입증으로 알아서 쓰므로 화면은 쓰지 않는다
import { esc, ART, EVENTS, teamTag, makeSound, soundIcon, move, confetti, clock, sleep } from './game-kit.js';
import { GAMES } from './game-host.js';

// 다시 묻기(감사 F2-2): 3초에서 두 배씩 늘려 30초까지. 판을 잃었거나(game_lost) 자리가 다 찼거나(full) 들어갈 수 없으면(401, 403) 멈춘다
export const retryWait = n => Math.min(30000, 3000 * 2 ** n);
export const giveUp = e => [401, 403].includes(e?.status) || ['game_lost', 'full'].includes(e?.code);

export function mountGamePlay(el, { lid, gid: fixed = '', api }) {
    const sfx = makeSound(false), offs = [];
    let fails = 0, game = null, me = null, gen = 0, dead = false, skew = 0, phase = '', busy = false, evId = null, shown = '', lateAt = 0;
    const root = document.createElement('div'); root.className = 'gp';
    root.innerHTML = `<header class="gp-top"><span class="gp-who"></span><b class="gp-score"></b><span class="gp-time" role="timer"></span><button type="button" class="gp-sound" aria-label="소리 켜기">${soundIcon(false)}</button></header><div class="gp-lift"></div><div class="gp-chip" role="status" hidden></div><main class="gp-main"></main><div class="gp-cover" hidden></div>`;
    el.replaceChildren(root);
    // 놓인 자리(학생 수업 화면을 덮는 칸)를 끝까지 채운다: 아래 흰 띠가 남지 않게(감사 D5)
    const fit = () => { const h = el.clientHeight; root.style.minHeight = (h > 200 ? h : Math.floor(innerHeight - root.getBoundingClientRect().top)) + 'px'; };
    addEventListener('resize', fit); requestAnimationFrame(fit);
    const $ = s => root.querySelector(s), main = $('.gp-main');
    const now = () => Date.now() + skew, mod = () => GAMES[game?.kind];
    const call = async (path, body = {}) => {
        for (let i = 0; ; i++) {
            const t0 = Date.now();
            try { const r = await api.studentCall('POST', `/lessons/${encodeURIComponent(lid)}/games/${game.gid}/${path}`, body); if (r.me?.at) skew = r.me.at - (t0 + Date.now()) / 2; return r; }
            // 끊김과 붐빔은 같은 요청을 다시 보낸다. 서버가 두 번 세지 않는다
            catch (e) { if (i >= 4 || giveUp(e) || ![0, 429, 503].includes(e.status)) throw e; await sleep(500 + i * 600 + Math.random() * 400); if (dead) throw e; }
        }
    };

    // ---- 위쪽 줄 ----
    function paintTop() {
        const g = mod();
        $('.gp-who').innerHTML = me?.team != null ? teamTag(me.team, 22) : esc(me?.nick || '');
        const v = me && g && me.score !== undefined ? `${me.score}${g.unit}` : '', box = $('.gp-score');
        if (box.textContent !== v) { box.textContent = v; move(box, [{ transform: 'scale(1.3)' }, { transform: 'scale(1)' }], { duration: 320 }); }
        $('.gp-lift').innerHTML = me?.world && g && me.status !== 'end' ? g.status(me) : '';
    }
    function paintChip() {
        const ev = game?.status === 'run' && game.ev && game.ev.until > now() ? game.ev : null, chip = $('.gp-chip'); chip.hidden = !ev; root.dataset.ev = ev?.k || '';
        if (!ev) return;
        const n = { ...EVENTS, ...mod().events }[ev.k]; chip.textContent = ev.k === 'boss' ? '먹구름! 문제를 맞혀 쫓아내요' : n.sub;
        if (ev.id !== evId) { evId = ev.id; sfx.play(ev.k === 'boss' ? 'boss' : 'event'); move(chip, [{ transform: 'scale(.7)' }, { transform: 'scale(1.06)', offset: .6 }, { transform: 'scale(1)' }], { duration: 420 }); }
    }
    const screen = (img, a, b = '') => { main.innerHTML = `<div class="gp-wait"><img src="${ART}${img}.svg" alt=""><h1>${a}</h1>${b ? `<p>${b}</p>` : ''}</div>`; };

    // ---- 문제 ----
    async function ask(g) {
        phase = 'ask'; const it = me.item, live = () => g === gen && !dead;
        if (it.wait > 0) {   // 틀린 뒤 숨 고르기: 3초 막대
            main.innerHTML = `<div class="gp-wait"><img src="${ART}jjumi-oops.svg" alt=""><h1>아쉬워요</h1><p>이 문제는 곧 다시 만나요</p><div class="gp-breath"><i style="animation-duration:${it.wait}ms"></i></div></div>`;
            await sleep(it.wait); if (!live()) return;
        }
        main.innerHTML = `<form class="gp-ask">${it.again ? '<p class="gp-again">다시 만난 문제</p>' : ''}<h1 class="gp-q ${it.question.length > 45 ? 'long' : ''}">${esc(it.question)}</h1><div class="gp-opts n${it.options.length}">${it.options.map((o, i) => `<button type="button" data-i="${i}" ${it.off.includes(i) ? 'disabled class="off"' : ''}><i>${i + 1}</i><span>${esc(o)}</span></button>`).join('')}</div></form>`;
        const form = main.firstElementChild;
        move(form, [{ transform: 'translateY(16px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 220 });
        const b = await new Promise(res => { form.onclick = e => { const x = e.target.closest('button'); if (x && !x.disabled) res(x); }; });
        if (!live()) return;
        form.onclick = null; b.classList.add('sent'); sfx.play('tap'); form.querySelectorAll('button').forEach(x => { x.disabled = true; });
        busy = true; const r = await call('answer', { turn: me.turn, choice: Number(b.dataset.i) }); busy = false;
        if (!live()) return;
        me = r.me;
        if (r.correct) {
            b.classList.add('right'); sfx.play('right'); form.insertAdjacentHTML('beforeend', `<div class="gp-yes" role="status">${r.hit ? '맞았어요! 먹구름에 한 방!' : me.streak >= 3 ? `${me.streak}문제 잇달아 맞혔어요!` : '맞았어요!'}</div>`);
            move(b, [{ transform: 'scale(1)' }, { transform: 'scale(1.05)' }, { transform: 'scale(1)' }], { duration: 300 }); paintTop(); await sleep(850);
        } else { b.classList.add('wrong'); sfx.play('wrong'); await move(b, [{ transform: 'translateX(0)' }, { transform: 'translateX(-9px)' }, { transform: 'translateX(9px)' }, { transform: 'translateX(-5px)' }, { transform: 'translateX(0)' }], { duration: 320 }); }
    }
    async function loop(g) {
        while (g === gen && !dead && me?.status === 'run') {
            paintTop();
            if (me.play) {
                phase = 'play';
                const next = await mod().turn(main, me, { sfx, game: () => game, live: () => g === gen && !dead, send: async b => { busy = true; try { return await call('act', b); } finally { busy = false; } } });
                if (g !== gen || !next) return;
                me = next;
            } else await ask(g);
        }
        if (g === gen && me?.status === 'end') sync();
    }
    const run = g => loop(g).catch(e => { busy = false; if (g !== gen || dead) return; sync(e.status === 409 ? 0 : 1500); });

    // 서버에 지금 내 상태를 물어 화면을 처음부터 맞춘다(들어오기, 시작, 계속, 끝, 어긋남)
    async function sync(wait = 0) {
        const g = ++gen; phase = 'sync';
        if (wait) await sleep(wait);
        if (g !== gen || dead || !game) return;
        try { me = (await call('join')).me; }
        catch (e) {
            if (g !== gen || dead) return;
            if (e.code === 'ended') { screen('jjumi-joy', '게임이 끝났어요', '다음 판에 함께해요'); return; }
            if (giveUp(e)) { screen('jjumi-oops', esc(e.message || '게임에 들어갈 수 없어요'), '선생님께 알려 주세요'); return; }
            screen('jjumi-oops', esc(e.message || '잠시 뒤 다시 할게요')); sync(retryWait(fails++)); return;
        }
        if (g !== gen || dead) return;
        fails = 0;
        paintTop(); paintChip();
        if (me.status === 'ready') return screen('jjumi-joy', `${esc(me.nick)}, 반가워요!`, '선생님이 곧 시작해요');
        if (me.status === 'end') return drawEnd();
        if (me.status === 'run') run(g);
    }
    function drawEnd() {
        phase = 'end'; const r = game.result, g = mod(), review = (game.review || []).slice(0, 5);
        if (!me.medal || !r) { if (!r && game.kind) return; return screen('jjumi-joy', '게임이 끝났어요'); }
        const win = game.mode === 'team' ? (r.win.includes(me.team) ? '우리 팀이 이겼어요!' : '우리 팀도 멋지게 해냈어요!') : g.endText(r);
        main.innerHTML = `<div class="gp-end"><img src="${ART}jjumi-joy.svg" alt=""><p class="gp-class">${esc(win)}</p><h1>${esc(me.medal.name)}</h1><p>${esc(me.medal.text)}</p><div class="gp-mine"><div><b>${me.score}</b>${g.unit}</div><div><b>${me.ok}</b>문제 맞힘</div></div>${review.length ? `<details><summary>문제 다시 보기</summary>${review.map(q => `<div class="gp-rev"><p>${esc(q.question)}</p><b>정답 ${esc(q.options[q.answer])}</b>${q.why ? `<span>${esc(q.why)}</span>` : ''}</div>`).join('')}</details>` : ''}</div>`;
        sfx.play('end'); confetti(root, 40);
    }

    function onGame(g) {
        if (dead) return;
        if (!g || (fixed && g.gid !== fixed)) { if (!game) screen('jjumi-joy', '게임을 기다려요'); return; }
        const b = game; game = g;
        const state = g.gid + g.status + (g.result ? 'r' : ''), cover = $('.gp-cover');
        cover.hidden = g.status !== 'pause'; if (g.status === 'pause') cover.innerHTML = `<div class="gp-wait"><img src="${ART}jjumi-joy.svg" alt=""><h1>잠깐 멈췄어요</h1><p>선생님을 봐 주세요</p></div>`;
        if (state !== shown) {
            const first = !shown; shown = state;
            if (g.status === 'end' && !g.result && g.kind) return;                    // 결과가 곧 온다
            if (g.status === 'pause' && !first) return;                                // 덮개만. 계속하면 다시 맞춘다
            if (g.status === 'run' && !first) screen('jjumi-joy', '시작!', GAMES[g.kind]?.rule || '');
            sync(first ? 0 : g.status === 'run' ? 900 + Math.random() * 700 : Math.random() * 800);   // 30명이 한꺼번에 몰리지 않게 흩는다
        } else if (b && (b.ev?.id !== g.ev?.id || b.past?.id !== g.past?.id)) {
            paintChip();
            if (phase === 'play' && !busy && !root.querySelector('.done,.gl-out')) sync();   // 두 배가 시작되거나 끝나 보이는 점수가 달라짐
        }
    }
    const beat = setInterval(() => {
        if (!game || dead) return;
        const left = game.status === 'pause' ? game.left : game.endAt - now(), t = $('.gp-time');
        t.textContent = ['run', 'pause'].includes(game.status) ? clock(left) : ''; t.classList.toggle('last', left <= 60000);
        paintChip();
        // 선생님 화면이 꺼져 있어도 판이 닫히게: 시간이 지났는데 끝 신호가 없으면 한 번씩 물어본다
        if (game.status === 'run' && left < -2500 && Date.now() - lateAt > 5000) { lateAt = Date.now(); sync(Math.random() * 1500); }
    }, 500);
    $('.gp-sound').onclick = () => { sfx.set(!sfx.on); $('.gp-sound').innerHTML = soundIcon(sfx.on); $('.gp-sound').setAttribute('aria-label', sfx.on ? '소리 끄기' : '소리 켜기'); sfx.play('tap'); };
    // 키보드: 숫자 1~4 로 보기 고르기
    const onKey = e => { const n = Number(e.key); if (n >= 1 && n <= 4 && phase === 'ask') root.querySelector(`.gp-opts button[data-i="${n - 1}"]:not(:disabled)`)?.click(); };
    addEventListener('keydown', onKey);
    Promise.resolve(api.watchDoc(`class_lessons/${lid}/quiz/game`, onGame, () => {})).then(off => dead ? off?.() : offs.push(off), () => {});
    return { destroy() { dead = true; gen++; clearInterval(beat); removeEventListener('keydown', onKey); removeEventListener('resize', fit); offs.forEach(f => f?.()); sfx.close(); root.remove(); } };
}
