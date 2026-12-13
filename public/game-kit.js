// 퀴즈 게임 화면 공통 도구: 팀 표시(색과 모양), 소리, 시간, 작은 도우미. 서버를 부르지 않는다.
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const ART = '/assets/game/';
export const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const clock = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

// 팀은 색만으로 나누지 않는다: 이름과 모양이 늘 함께 나온다
export const TEAMS = [
    { name: '별팀', flag: 'team-star.svg', c: '#FFC83D', ink: '#1d1d1f', sym: '#7A5200', d: 'M12 1.8 15.1 8.4 22.3 9.3 17 14.2 18.4 21.4 12 17.8 5.6 21.4 7 14.2 1.7 9.3 8.9 8.4Z' },
    { name: '달팀', flag: 'team-moon.svg', c: '#2F62E0', ink: '#ffffff', sym: '#ffffff', d: 'M15.5 2.2A10 10 0 1 0 21.8 15.6 8.2 8.2 0 0 1 15.5 2.2Z' },
    { name: '잎팀', flag: 'team-leaf.svg', c: '#1F8F61', ink: '#ffffff', sym: '#ffffff', d: 'M21.5 2.5C10 2 3 7.5 3 14.5 3 16 3.3 17.3 3.9 18.4L1.8 20.9 3.7 22.4 5.8 19.9C13.5 23.5 22.5 17 21.5 2.5Z' },
    { name: '하트팀', flag: 'team-heart.svg', c: '#D9417A', ink: '#ffffff', sym: '#ffffff', d: 'M12 21.5C4 15.5 1.5 11.5 1.5 8A5.5 5.5 0 0 1 12 5.8 5.5 5.5 0 0 1 22.5 8C22.5 11.5 20 15.5 12 21.5Z' }
];
export const shape = (t, size = 24) => `<svg class="g-shape" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><path d="${TEAMS[t].d}" fill="currentColor"/></svg>`;
export const teamTag = (t, size) => `<span class="g-team" style="--t:${TEAMS[t].c};--ti:${TEAMS[t].ink}">${shape(t, size)}${TEAMS[t].name}</span>`;

// 사건 알림 글. 게임마다 다른 사건은 그 게임 화면(game-boat.js, game-land.js)의 events 가 더한다
export const EVENTS = {
    double: { name: '두 배 시간', sub: '지금은 모두 두 배!', img: 'ev-double.svg' },
    final: { name: '마지막 1분', sub: '끝까지 모두 두 배!', img: 'ev-final.svg' },
    boss: { name: '먹구름이 나타났어요', sub: '다 같이 문제를 맞혀 쫓아내요', img: 'boss.svg' },
    bossWin: { name: '먹구름을 물리쳤어요', sub: '모두에게 선물!', img: 'ev-gift.svg' },
    bossLose: { name: '먹구름이 지나갔어요', sub: '잃은 것은 없어요. 다시 가요!' }
};

// ---- 소리: WebAudio 로 그때그때 만든다(파일 없음). 처음 누를 때 열린다 ----
export function makeSound(on) {
    let ac = null;
    const ctx = () => {
        if (!ac) { const C = window.AudioContext || window.webkitAudioContext; if (!C) return null; ac = new C(); }
        if (ac.state === 'suspended') ac.resume().catch(() => {});
        return ac;
    };
    const tone = (f, at, len, { type = 'sine', vol = .16, to = f } = {}) => {
        const c = ctx(); if (!c) return;
        const o = c.createOscillator(), g = c.createGain(), t = c.currentTime + at;
        o.type = type; o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(Math.max(30, to), t + len);
        g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + .015); g.gain.exponentialRampToValueAtTime(.0001, t + len);
        o.connect(g).connect(c.destination); o.start(t); o.stop(t + len + .02);
    };
    const noise = (at, len, vol = .2, freq = 1200) => {
        const c = ctx(); if (!c) return;
        const b = c.createBuffer(1, c.sampleRate * len, c.sampleRate), d = b.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 2;
        const s = c.createBufferSource(), g = c.createGain(), f = c.createBiquadFilter();
        s.buffer = b; f.type = 'bandpass'; f.frequency.value = freq; g.gain.value = vol;
        s.connect(f).connect(g).connect(c.destination); s.start(c.currentTime + at);
    };
    const run = (notes, step, len, o) => notes.forEach((n, i) => tone(n, i * step, len, o));
    const S = {
        tap: () => tone(520, 0, .07, { vol: .08 }),
        right: () => run([659, 880], .09, .2),
        wrong: () => tone(300, 0, .25, { to: 220, vol: .1 }),
        puff: (lv = 1) => { noise(0, .22, .1, 500 + lv * 120); tone(240 + lv * 70, 0, .28, { to: 330 + lv * 95, vol: .12 }); },
        pop: () => { noise(0, .16, .5, 1800); tone(700, 0, .12, { to: 160, vol: .14 }); },
        float: () => run([523, 659, 784, 1047], .07, .24, { vol: .12 }),
        land: () => run([392, 523], .07, .16, { type: 'triangle' }),
        take: () => { noise(0, .12, .25, 400); run([392, 587, 784], .08, .2, { type: 'triangle' }); },
        bloop: () => tone(420 + Math.random() * 260, 0, .12, { to: 820, vol: .05 }),
        hit: () => { noise(0, .1, .2, 260); tone(130, 0, .16, { to: 70, vol: .22, type: 'triangle' }); },
        boss: () => run([196, 185, 175, 131], .16, .34, { type: 'sawtooth', vol: .07 }),
        event: () => run([523, 659, 784, 1047, 1319], .08, .3, { type: 'triangle', vol: .13 }),
        tick: () => tone(880, 0, .06, { vol: .07 }),
        end: () => run([523, 523, 523, 698, 880, 1047], .14, .42, { type: 'triangle', vol: .15 })
    };
    return {
        get on() { return on; },
        set(v) { on = v; if (v) ctx(); },
        play(name, ...a) { if (!on) return; try { S[name]?.(...a); } catch { /* 소리는 없어도 된다 */ } },
        close() { try { ac?.close(); } catch { /* 이미 닫힘 */ } ac = null; }
    };
}
export const soundIcon = on => `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M3 9.5V14.5H7L12.5 19V5L7 9.5Z" fill="currentColor"/><path d="${on ? 'M15.5 9A4.5 4.5 0 0 1 15.5 15M18 6.5A8 8 0 0 1 18 17.5' : 'M16 9.5 21 14.5M21 9.5 16 14.5'}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`;

// 요소 하나를 잠깐 움직인다(transform 과 opacity 만). 움직임 줄이기를 켰으면 건너뛴다
export function move(el, frames, opt) {
    if (!el?.animate || reduced()) return Promise.resolve();
    return el.animate(frames, { easing: 'cubic-bezier(.2,.8,.3,1)', fill: 'none', ...opt }).finished.catch(() => {});
}
// 색종이. 끝나면 스스로 사라진다
export function confetti(box, n = 60) {
    if (reduced()) return;
    const w = box.clientWidth, h = box.clientHeight;
    for (let i = 0; i < n; i++) {
        const d = document.createElement('i'), x = (Math.random() - .5) * 160;
        d.className = 'g-confetti'; d.style.background = [...TEAMS.map(t => t.c), '#6D4AE8'][i % 5]; d.style.left = Math.random() * w + 'px'; box.appendChild(d);
        d.animate([{ transform: 'translate(0,-20px) rotate(0)', opacity: 1 }, { transform: `translate(${x}px,${h + 20}px) rotate(${400 + Math.random() * 500}deg)`, opacity: .9 }],
            { duration: 1800 + Math.random() * 1600, delay: Math.random() * 500, easing: 'cubic-bezier(.3,.2,.7,1)', fill: 'both' }).finished.then(() => d.remove(), () => d.remove());
    }
}
