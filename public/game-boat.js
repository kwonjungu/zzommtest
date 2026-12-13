// 게임 화면 1: 두둥실 방울배. 큰 화면(host)과 학생의 방울 불기(turn). 규칙은 서버 lib/game-boat.js.
import { esc, ART, TEAMS, teamTag, move, sleep, reduced } from './game-kit.js';

const SIZE = [0, .34, .46, .58, .72, .86, 1];          // 방울 크기(가장 큰 방울에 견준 비율)
const STAGES = [[12, '구름'], [34, '무지개'], [55, '비행기길'], [75, '별나라'], [100, '달']];   // 배가 이만큼(%) 오르면 닿는 곳
const KINDS = { plain: '방울을 불어요', gold: '금방울! 점수 두 배', strong: '튼튼 방울! 처음 세 번은 안 터져요', share: '나눔 방울! 친구도 함께 받아요' };
const bubbleSvg = '<svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="47" class="gb-skin"/><path d="M21 40A33 33 0 0 1 42 20" class="gb-shine"/><circle cx="74" cy="70" r="4" class="gb-dot"/></svg>';
// 배 위 방울 다발 자리(가로 %, 세로 %)
const BUNCH = [[50, 6], [26, 12], [72, 14], [40, 38], [62, 42], [14, 36], [86, 40], [28, 62], [74, 64], [50, 72], [12, 58], [90, 62]];

export default {
    id: 'boat', name: '두둥실 방울배', art: 'card-boat.svg', mode: 'solo',
    rule: '맞히면 방울을 불어요. 크게 불수록 좋지만 터질 수 있어요.',
    goal: { solo: '다 같이 배를 달까지 띄워요', team: '우리 팀 배를 가장 높이 띄워요' },
    unit: '점',
    events: { safe: { name: '튼튼 방울 시간', sub: '지금은 방울이 안 터져요!' } },

    // ---- 선생님 큰 화면 ----
    host(el, { sfx, say }) {
        el.innerHTML = `<div class="gb-sky"><img class="gb-world" src="${ART}sky.svg" alt=""><div class="gb-fleet"></div><div class="gb-air"></div></div>`;
        const sky = el.querySelector('.gb-sky'), world = el.querySelector('.gb-world'), fleet = el.querySelector('.gb-fleet'), air = el.querySelector('.gb-air');
        let boats = [], seen = null, stage = -1, last = null, dead = false, timer = 0;
        const queue = [];
        const place = () => {
            if (!last || !boats.length) return;
            const lanes = last.lanes, avg = lanes.reduce((a, b) => a + b, 0) / lanes.length, view = sky.clientHeight, all = world.offsetHeight || view * 4;
            world.style.transform = `translate3d(0, ${Math.round((all - view) * Math.min(100, avg) / 100)}px, 0)`;
            // 팀 배는 평균보다 앞서면 위로, 뒤지면 아래로. 화면 밖으로는 나가지 않는다
            lanes.forEach((v, i) => { const off = Math.max(-view * .16, Math.min(view * .24, (v - avg) / 100 * view * 1.6)); boats[i].style.transform = `translate3d(0, ${-Math.round(off)}px, 0)`; });
        };
        const build = (n, team) => {
            fleet.innerHTML = Array.from({ length: n }, (_, i) => `<div class="gb-lane"><div class="gb-ship" data-n="${n}"><div class="gb-bob"><div class="gb-bunch"></div><img src="${ART}boat.svg" alt="">${team ? `<div class="gb-flag">${teamTag(i, 26)}</div>` : ''}</div></div></div>`).join('');
            boats = [...fleet.querySelectorAll('.gb-ship')];
        };
        const bunch = (i, v) => {   // 높이 오를수록 방울이 늘어난다
            const b = boats[i].querySelector('.gb-bunch'), want = Math.min(BUNCH.length, 1 + Math.floor(v / 9));
            while (b.children.length < want) {
                const k = b.children.length, d = document.createElement('i');
                d.className = 'gb-ball c' + k % 4; d.style.left = BUNCH[k][0] + '%'; d.style.bottom = BUNCH[k][1] + '%'; d.innerHTML = bubbleSvg; b.appendChild(d);
                move(d.firstElementChild, [{ transform: 'scale(0)' }, { transform: 'scale(1)' }], { duration: 500 });
            }
        };
        const rise = f => {   // 학생이 띄운 방울이 별명을 달고 배로 올라간다
            const ship = boats[f.t >= 0 ? f.t : 0]; if (!ship || dead) return;
            const s = sky.getBoundingClientRect(), b = ship.getBoundingClientRect(), d = document.createElement('div'), px = Math.round(92 + SIZE[f.lv] * 80);
            d.className = `gb-rise k-${f.k}`; d.style.width = d.style.height = px + 'px';
            d.innerHTML = `${bubbleSvg}<span><b>${esc(f.n)}</b>${f.v}점${f.to ? `<small>${esc(f.to)}도 함께</small>` : ''}</span>`;
            air.appendChild(d);
            const x = b.left - s.left + b.width / 2 - px / 2, x0 = Math.max(0, Math.min(s.width - px, x + (Math.random() - .5) * Math.min(s.width * .8 / boats.length, 620))), y1 = b.top - s.top - px * .2;
            if (reduced()) { d.style.transform = `translate(${x0}px, ${s.height * .6}px)`; setTimeout(() => d.remove(), 1600); return; }
            d.animate([
                { transform: `translate(${x0}px, ${s.height}px) scale(.7)` }, { transform: `translate(${x0 + 18}px, ${s.height * .62}px) scale(1)`, offset: .45 },
                { transform: `translate(${x}px, ${y1}px) scale(.92)`, offset: .93, opacity: 1 }, { transform: `translate(${x}px, ${y1}px) scale(1.25)`, opacity: 0 }
            ], { duration: 2800, easing: 'cubic-bezier(.35,.1,.4,1)', fill: 'both' }).finished.then(() => {
                d.remove();
                if (!dead) move(ship.querySelector('.gb-bob'), [{ transform: 'translateY(0)' }, { transform: 'translateY(-16px) rotate(-1.5deg)' }, { transform: 'translateY(0)' }], { duration: 420 });
            }, () => d.remove());
            sfx.play('bloop');
        };
        // 한꺼번에 온 소식은 조금씩 벌려 띄운다: 어수선하지 않게
        const drain = () => { if (dead) return; const f = queue.shift(); if (f) rise(f); timer = setTimeout(drain, queue.length > 6 ? 110 : 260); };
        drain();
        addEventListener('resize', place); world.addEventListener('load', place);
        return {
            update(b, game) {
                if (!b.lanes?.length) return;
                if (boats.length !== b.lanes.length) build(b.lanes.length, game.mode === 'team');
                last = b; place(); b.lanes.forEach((v, i) => bunch(i, v));
                const top = Math.max(...b.lanes), s = STAGES.filter(([p]) => top >= p).length;
                if (stage >= 0 && s > stage && game.status === 'run') {
                    const moon = s === STAGES.length;
                    say(`${game.mode === 'team' ? TEAMS[b.lanes.indexOf(top)].name + '이 ' : ''}${STAGES[s - 1][1]}${moon ? '에 닿았어요!' : '까지 올라왔어요!'}`, moon ? '남은 시간에는 더 높이 가요' : '', { party: moon });
                }
                stage = s;
                const fresh = seen === null ? [] : (b.recent || []).filter(f => f.lv && f.i > seen);
                seen = b.recent?.length ? b.recent[b.recent.length - 1].i : seen ?? 0;
                queue.push(...fresh);
                const king = fresh.find(f => f.king); if (king) say(`${king.n}의 왕방울!`, '모두에게 5점');
            },
            destroy() { dead = true; clearTimeout(timer); removeEventListener('resize', place); }
        };
    },
    lane: v => `${Math.round(v)}m`,
    endText: r => r.lift >= 100 ? '우리 반이 달에 닿았어요!' : `우리 반이 ${STAGES.filter(([p]) => r.lift >= p).pop()?.[1] || '하늘'}까지 올라갔어요!`,

    // ---- 학생: 배가 달까지 얼마나 올랐는지 ----
    status: me => `<div class="gb-lift" role="img" aria-label="배가 달까지 ${me.world.lift}퍼센트 올랐어요"><div><span style="transform:translateX(${Math.min(100, me.world.lift)}%)"><img src="${ART}jjumi-ride.svg" alt=""></span></div><i></i></div>`,

    // ---- 학생: 맞힌 뒤 방울 불기. 다 끝나면 다음 상태(me)를 돌려준다 ----
    async turn(box, me, { send, sfx, live }) {
        const k0 = me.play.k;
        box.innerHTML = `<div class="gb-play k-${k0}"><p class="gb-kind">${KINDS[k0]}</p><div class="gb-stage"><div class="gb-bub"><div class="gb-wob">${bubbleSvg}</div><b class="gb-val"></b></div><img class="gb-jj" src="${ART}jjumi-blow.svg" alt=""></div><div class="gb-btns"><button type="button" class="g-big ghost" data-do="puff"></button><button type="button" class="g-big" data-do="float"></button></div></div>`;
        const root = box.firstElementChild, stage = root.querySelector('.gb-stage'), bub = root.querySelector('.gb-bub'), wob = root.querySelector('.gb-wob'), val = root.querySelector('.gb-val'), jj = root.querySelector('.gb-jj'), [puff, float] = root.querySelectorAll('button');
        const paint = p => {
            bub.style.setProperty('--s', SIZE[p.lv]);
            root.dataset.risk = p.safe || !p.next ? 0 : Math.max(0, p.lv - 2);   // 커질수록 떨림이 세진다(터질 낌새)
            val.textContent = p.now;
            puff.innerHTML = p.next ? `<span>더 불기</span><small>${p.safe ? '안 터져요, ' : '커지면 '}${p.next}점</small>` : '<span>가장 큰 방울!</span><small>이제 띄워요</small>';
            float.innerHTML = `<span>띄우기</span><small>${p.now}점 받기</small>`;
            puff.disabled = !p.next; float.disabled = false;
            (p.next ? puff : float).focus({ preventScroll: true });
        };
        const note = (a, b) => {
            const d = document.createElement('div'); d.className = 'gb-say'; d.setAttribute('role', 'status'); d.innerHTML = `<b>${esc(a)}</b><span>${esc(b)}</span>`; stage.appendChild(d);
            move(d, [{ transform: 'translate(-50%, 20px) scale(.8)', opacity: 0 }, { transform: 'translate(-50%, 0) scale(1)', opacity: 1 }], { duration: 260 });
        };
        paint(me.play); sfx.play('puff', 1);
        move(wob, [{ transform: 'scale(0)' }, { transform: 'scale(1)' }], { duration: 420 });
        for (;;) {
            const what = await new Promise(res => { root.onclick = e => { const b = e.target.closest('button[data-do]'); if (b && !b.disabled) res(b.dataset.do); }; });
            if (!live()) return null;
            root.onclick = null; puff.disabled = float.disabled = true;
            const asked = send({ turn: me.turn, n: me.play.n, do: what });
            if (what === 'puff') {   // 숨을 들이쉬는 짧은 움직임이 두근거림이 된다. 그동안 서버가 정한다
                sfx.play('tap');
                move(jj, [{ transform: 'scale(1)' }, { transform: 'scale(1.12,.92)' }, { transform: 'scale(.94,1.08)' }, { transform: 'scale(1)' }], { duration: 520 });
                move(wob, [{ transform: 'scale(1)' }, { transform: 'scale(1.07,.94)' }, { transform: 'scale(.94,1.08)' }, { transform: 'scale(1.03)' }], { duration: 520 });
                await Promise.all([asked, sleep(reduced() ? 150 : 520)]);
            }
            const r = await asked;
            if (!live()) return null;
            if (r.puff) { me = r.me; paint(me.play); sfx.play('puff', me.play.lv); continue; }
            root.classList.add('done');
            if (r.pop) {
                sfx.play('pop'); root.classList.add('popped'); jj.src = ART + 'jjumi-oops.svg';
                for (let i = 0; i < 12; i++) {
                    const d = document.createElement('i'), a = i / 12 * 6.28, far = 90 + i % 3 * 34; d.className = 'gb-drop'; stage.appendChild(d);
                    move(d, [{ transform: 'translate(-50%,-50%) scale(1)', opacity: 1 }, { transform: `translate(calc(-50% + ${Math.cos(a) * far}px), calc(-50% + ${Math.sin(a) * far}px)) scale(.3)`, opacity: 0 }], { duration: 620 }).then(() => d.remove());
                }
                note('톡! 터졌어요', `물방울 ${r.gain}점은 받았어요`); await sleep(1500);
            } else {
                sfx.play('float'); jj.src = ART + 'jjumi-joy.svg'; root.classList.add('flown');
                note(`${r.king ? '왕방울! ' : ''}+${r.gain}점`, r.king ? '반 모두에게 5점을 선물했어요' : r.to ? `${r.to}도 ${r.gain}점을 받았어요` : '방울이 배로 올라가요'); await sleep(r.king || r.to ? 1900 : 1200);
            }
            return r.me;
        }
    }
};
