// 게임 화면 2: 쭈미섬 땅따먹기. 큰 화면의 육각 지도(host)와 학생의 세 갈래 고르기(turn). 규칙은 서버 lib/game-land.js.
import { esc, ART, TEAMS, move, sleep, reduced } from './game-kit.js';

const ABC = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';   // 지도 글자(서버와 같아야 한다)
const SOLO = ['#FFD97A', '#A9C7FF', '#A8E0BF', '#FFB3CC', '#D6C4FF', '#FFC7A1', '#9FE3E6', '#E4E08A', '#F0B6F2', '#B9D7A0'];
const R = 30, HW = Math.sqrt(3) * R, NS = 'http://www.w3.org/2000/svg';
const hex = r => Array.from({ length: 6 }, (_, k) => `${(r * Math.sin(Math.PI / 3 * k)).toFixed(1)},${(-r * Math.cos(Math.PI / 3 * k)).toFixed(1)}`).join(' ');
const TOWER = 'M-17 15V-13H-10V-7H-4V-13H4V-7H10V-13H17V15Z';

// 육각 지도 하나. own 을 주면(학생 화면) 개인전에서 내 땅만 또렷하다
function hexMap(box, W, { team, own = -1 }) {
    const svg = document.createElementNS(NS, 'svg'), at = i => { const x = i % W, y = (i - x) / W; return [x * HW + (y % 2) * HW / 2, y * R * 1.5]; };
    svg.setAttribute('class', 'gl-map'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', '땅 지도');
    svg.innerHTML = '<g class="gl-base"></g><g class="gl-top"></g><g class="gl-names"></g>';
    const [base, top, names] = svg.children, cells = []; box.appendChild(svg);
    let cur = [];
    const who = c => ABC.indexOf(c[0]);
    const face = c => {
        const k = who(c), lv = ABC.indexOf(c[1]);
        if (k < 0) return '';
        // 팀은 모양으로도 구별한다. 성(2층)은 탑 안에 팀 모양
        if (team) return lv > 1 ? `<path d="${TOWER}" fill="${TEAMS[k].sym}"/><path d="${TEAMS[k].d}" fill="${TEAMS[k].c}" transform="translate(-7.5 -3) scale(.62)"/>` : `<path d="${TEAMS[k].d}" fill="${TEAMS[k].sym}" opacity=".85" transform="translate(-12 -12)"/>`;
        return lv > 1 && (own < 0 || own === k) ? `<text y="17" class="gl-lv">${lv}층</text>` : '';
    };
    const fill = c => c[0] === '.' ? '#FBF1D6' : team ? TEAMS[who(c)].c : own < 0 ? SOLO[who(c) % SOLO.length] : who(c) === own ? '#FFC83D' : '#DDD3EE';
    return {
        set(map, labels) {
            const next = [], first = !cells.length; for (let i = 1; i < map.length; i += 2) next.push(map.slice(i, i + 2));
            if (first) {
                let x1 = 1e9, y1 = 1e9, x2 = -1e9, y2 = -1e9;
                next.forEach((c, i) => {
                    if (c[0] === '~') return;
                    const [x, y] = at(i); x1 = Math.min(x1, x); x2 = Math.max(x2, x); y1 = Math.min(y1, y); y2 = Math.max(y2, y);
                    base.insertAdjacentHTML('beforeend', `<polygon points="${hex(R + 2)}" transform="translate(${x} ${y + 9})"/>`);
                    top.insertAdjacentHTML('beforeend', `<g transform="translate(${x} ${y})"><g class="gl-cell"><polygon points="${hex(R - .5)}"/><g></g></g></g>`);
                    cells[i] = top.lastElementChild.firstElementChild;
                });
                svg.setAttribute('viewBox', `${x1 - R} ${y1 - R - 4} ${x2 - x1 + 2 * R} ${y2 - y1 + 2 * R + 16}`);
            }
            next.forEach((c, i) => {
                if (c === cur[i] || !cells[i]) return;
                const g = cells[i], turned = cur[i] && cur[i][0] !== c[0];
                g.firstElementChild.setAttribute('fill', fill(c)); g.lastElementChild.innerHTML = face(c);
                if (!first) move(g, turned ? [{ transform: 'scale(.2) rotate(-50deg)' }, { transform: 'scale(1.35) rotate(0)', offset: .6 }, { transform: 'scale(1)' }] : [{ transform: 'scale(1.3)' }, { transform: 'scale(1)' }], { duration: 560 });
            });
            cur = next;
            if (!labels) return;
            // 개인전: 땅 덩어리 가운데쯤에 주인 별명
            const by = new Map(); next.forEach((c, i) => { const k = who(c); if (k >= 0 && cells[i]) { if (!by.has(k)) by.set(k, []); by.get(k).push(at(i)); } });
            names.innerHTML = [...by].map(([k, ps]) => {
                const cx = ps.reduce((a, p) => a + p[0], 0) / ps.length, cy = ps.reduce((a, p) => a + p[1], 0) / ps.length;
                const [x, y] = ps.sort((a, b) => Math.hypot(a[0] - cx, a[1] - cy) - Math.hypot(b[0] - cx, b[1] - cy))[0];
                return `<text x="${x}" y="${y + 2}">${esc((labels[k] || '').slice(0, 6))}</text>`;
            }).join('');
        },
        point(i) { const p = svg.createSVGPoint(); [p.x, p.y] = at(i); const q = p.matrixTransform(svg.getScreenCTM()); return [q.x, q.y]; },
        flash(is) { is.forEach((i, k) => cells[i] && move(cells[i], [{ transform: 'scale(1)' }, { transform: 'scale(1.7)' }, { transform: 'scale(1)' }], { duration: 620, delay: 140 + k * 90 })); }
    };
}
const ICON = {
    grow: `<svg viewBox="0 0 60 60" aria-hidden="true"><polygon points="${hex(16)}" transform="translate(16 30)" fill="#FFC83D"/><polygon points="${hex(15)}" transform="translate(44 30)" fill="#FBF1D6" stroke="#6D4AE8" stroke-width="3" stroke-dasharray="6 4"/><path d="M38 30H50M44 24V36" stroke="#6D4AE8" stroke-width="5" stroke-linecap="round"/></svg>`,
    mystery: `<svg viewBox="0 0 60 60" aria-hidden="true"><polygon points="${hex(28)}" transform="translate(30 30)" fill="#6D4AE8"/><path d="M22 24C22 13 39 13 39 24 39 31 30 30 30 38" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round"/><circle cx="30" cy="46" r="3.8" fill="#fff"/></svg>`,
    take: '<svg viewBox="0 0 60 60" aria-hidden="true"><path d="M14 54V8" stroke="#3B2594" stroke-width="6" stroke-linecap="round"/><path d="M17 9C28 2 36 16 50 8V32C36 40 28 26 17 33Z" fill="#D9417A"/></svg>',
    star: `<svg viewBox="0 0 60 60" aria-hidden="true"><path d="M6 50 26 32M4 34 18 24M22 56 34 44" stroke="#FFC83D" stroke-width="5" stroke-linecap="round"/><path transform="translate(20 2) scale(1.6)" d="${TEAMS[0].d}" fill="#FFC83D" stroke="#7A5200" stroke-width="1.2"/></svg>`
};
const choices = ({ mult: m, sure, third }) => [
    ['grow', '넓히기', `꼭 ${m}칸`],
    ['mystery', '물음표', sure ? `${m}칸 아니면 ${3 * m}칸` : `꽝, ${m}칸, ${3 * m}칸 중 하나`],
    third === 'take' ? ['take', '되찾기', sure ? `상대 땅 ${m}칸, 꼭 성공` : `상대 땅 ${m}칸, 실패할 수도`] : ['star', '별똥별', sure ? `두 번에 한 번 ${6 * m}칸` : `드물게 ${6 * m}칸!`]
];

export default {
    id: 'land', name: '쭈미섬 땅따먹기', art: 'card-land.svg', mode: 'team',
    rule: '맞히면 땅을 넓혀요. 안전하게 한 칸, 아니면 모험!',
    goal: { solo: '내 땅을 가장 넓게 만들어요', team: '우리 팀 색으로 섬을 물들여요' },
    unit: '칸',
    events: { lucky: { name: '행운 시간', sub: '물음표와 모험이 더 잘 돼요!' } },

    host(el, { sfx }) {
        el.innerHTML = '<div class="gl-sea"><div class="gl-island"></div><div class="gl-air"></div></div>';
        const island = el.querySelector('.gl-island'), air = el.querySelector('.gl-air');
        let map = null, seen = null, dead = false;
        const tag = f => {   // 바뀐 자리에서 별명이 떠오른다
            const i = f.at?.[0]; if (i === undefined || !map || dead) return;
            const s = air.getBoundingClientRect(), [x, y] = map.point(i), d = document.createElement('div');
            d.className = 'gl-tag'; d.innerHTML = `<b>${esc(f.n)}</b> +${f.v}`;
            if (f.t >= 0) { d.style.setProperty('--t', TEAMS[f.t].c); d.style.setProperty('--ti', TEAMS[f.t].ink); }
            air.appendChild(d);
            const tx = Math.max(4, Math.min(s.width - d.offsetWidth - 4, x - s.left - d.offsetWidth / 2)), ty = y - s.top - 42;
            if (reduced()) { d.style.transform = `translate(${tx}px, ${ty}px)`; setTimeout(() => d.remove(), 1600); return; }
            d.animate([{ transform: `translate(${tx}px, ${ty + 16}px) scale(.6)`, opacity: 0 }, { transform: `translate(${tx}px, ${ty}px) scale(1)`, opacity: 1, offset: .15 }, { transform: `translate(${tx}px, ${ty - 24}px)`, opacity: 1, offset: .8 }, { transform: `translate(${tx}px, ${ty - 40}px)`, opacity: 0 }], { duration: 2100, easing: 'ease-out', fill: 'both' }).finished.then(() => d.remove(), () => d.remove());
        };
        return {
            update(b, game) {
                if (!b.map) return;
                const team = game.mode === 'team';
                if (!map) map = hexMap(island, b.W, { team });
                map.set(b.map, team ? null : b.names);
                const fresh = seen === null ? [] : (b.recent || []).filter(f => f.what && f.i > seen);
                seen = b.recent?.length ? b.recent[b.recent.length - 1].i : seen ?? 0;
                fresh.slice(-6).forEach((f, k) => setTimeout(() => { if (dead) return; tag(f); sfx.play(f.foe !== undefined ? 'take' : 'bloop'); }, k * 220));
            },
            destroy() { dead = true; }
        };
    },
    lane: v => `${v}칸`,
    endText: r => r.empty ? '섬을 거의 다 물들였어요!' : '우리 반이 섬을 모두 물들였어요!',
    status: () => '',

    async turn(box, me, { send, sfx, live, game }) {
        const team = game().mode === 'team', w = me.world;
        box.innerHTML = `<div class="gl-play"><div class="gl-mini"></div><div class="gl-pick"><p class="gl-ask">${me.play.sure ? '이번 모험은 잘 될 거예요!' : '무엇을 할까요?'}</p>${choices(me.play).map(([k, t, s]) => `<button type="button" class="gl-card" data-pick="${k}">${ICON[k]}<span><b>${t}</b><small>${s}</small></span></button>`).join('')}</div></div>`;
        const root = box.firstElementChild, map = hexMap(root.querySelector('.gl-mini'), w.W, { team, own: w.own }); map.set(w.map);
        root.querySelector('button').focus({ preventScroll: true });
        const b = await new Promise(res => { root.onclick = e => { const x = e.target.closest('button[data-pick]'); if (x) res(x); }; });
        if (!live()) return null;
        root.onclick = null; sfx.play('tap'); b.classList.add('on'); root.querySelectorAll('button').forEach(x => { x.disabled = true; });
        const asked = send({ turn: me.turn, n: me.play.n, pick: b.dataset.pick });
        if (b.dataset.pick !== 'grow') {
            move(b.querySelector('svg'), [{ transform: 'rotate(0)' }, { transform: 'rotate(-14deg)' }, { transform: 'rotate(14deg)' }, { transform: 'rotate(-14deg)' }, { transform: 'rotate(0)' }], { duration: 640 });
            await Promise.all([asked, sleep(reduced() ? 150 : 650)]);
        }
        const r = await asked;
        if (!live()) return null;
        map.set(r.me.world.map); map.flash(r.got.concat(r.lost));
        const foe = r.foe !== undefined ? TEAMS[r.foe].name : '';
        const [a, c] = r.miss ? ['아깝다!', '다음 모험은 잘 될 거예요'] : foe && r.got.length ? [`${foe} 땅을 되찾았어요!`, `우리 땅 +${r.got.length}`] : foe ? ['성벽을 허물었어요!', `${foe} 성이 낮아졌어요`] : [`+${r.gain}칸!`, r.gain >= 3 ? '와, 땅이 쑥 넓어졌어요' : '땅이 넓어졌어요'];
        sfx.play(r.miss ? 'wrong' : foe ? 'take' : r.gain >= 3 ? 'event' : 'land');
        const pick = root.querySelector('.gl-pick');
        pick.innerHTML = `<div class="gl-out" role="status"><img src="${ART}${r.miss ? 'jjumi-oops' : 'jjumi-joy'}.svg" alt=""><b>${esc(a)}</b><span>${esc(c)}</span></div>`;
        move(pick.firstElementChild, [{ transform: 'scale(.8)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 260 });
        await sleep(1600);
        return r.me;
    }
};
