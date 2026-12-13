'use strict';
// 게임 규칙 2: 쭈미섬 땅따먹기. 맞히면 세 가지 가운데 하나를 골라 땅을 넓힌다. 반 전체가 보는 육각 지도가 실시간으로 바뀐다.
//   팀전(기본): 넓히기(꼭 1칸), 물음표(0, 1, 3칸), 되찾기(상대 팀 땅. 성공하면 내 땅 +1, 상대 땅 -1)
//   개인전: 넓히기, 물음표, 별똥별(드물게 6칸). 남의 땅은 뺏지 않는다(한 학생이 계속 빼앗기는 일이 없게)
// 빈 땅이 없으면 자기 땅에 성을 쌓아 올린다(한 층에 1점, 뺏으려면 한 층씩 허물어야 함). 규칙 모양은 docs/GAME.md 6장.
const U = require('./shared/util');

// 지도는 글 하나: 'M' + 칸마다 두 글자(주인, 층. 층도 ABC 글자). 주인은 편 또는 학생 순번의 글자, '.' 빈 땅, '~' 바다
const ABC = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const parse = s => { const out = []; for (let i = 1; i < s.length; i += 2) out.push([s[i], ABC.indexOf(s[i + 1])]); return out; };
const join = m => 'M' + m.map(([o, l]) => o + ABC[l]).join('');
const CAP = { team: 2, solo: 61 };               // 성의 최고 층. 팀전은 낮게: 땅이 다 차면 되찾기가 자주 일어나 지도가 계속 바뀐다
const TAKE = { base: .6, behind: .75 };
const STAR = { p: .2, n: 6 };

// 홀수 줄이 반 칸 오른쪽으로 밀린 육각 격자의 이웃
function around(i, W, H) {
    const x = i % W, y = (i - x) / W, d = y % 2 ? 1 : 0;
    return [[x - 1, y], [x + 1, y], [x - 1 + d, y - 1], [x + d, y - 1], [x - 1 + d, y + 1], [x + d, y + 1]].filter(([a, b]) => a >= 0 && b >= 0 && a < W && b < H).map(([a, b]) => b * W + a);
}
const dist = (a, b, W) => { const ax = a % W, ay = (a - ax) / W, bx = b % W, by = (b - bx) / W; return Math.hypot(ax + (ay % 2) / 2 - bx - (by % 2) / 2, (ay - by) * .87); };
const pick = (a, rand) => a[Math.floor(rand() * a.length)];

// 주인 o 의 땅을 n 번 넓힌다: 맞닿은 빈 땅 → 가까운 빈 땅 → 자기 성 쌓기. 바뀐 칸 번호를 돌려준다
function grow(m, o, n, { W, H, cap, rand }) {
    const got = [];
    for (let k = 0; k < n; k++) {
        const mine = [], empty = [];
        m.forEach(([w], i) => { if (w === o) mine.push(i); else if (w === '.') empty.push(i); });
        if (empty.length) {
            const touch = empty.map(i => [i, around(i, W, H).filter(j => m[j][0] === o).length]).filter(([, c]) => c);
            // 많이 맞닿은 쪽부터: 땅이 실처럼 흩어지지 않고 덩어리로 자란다
            const best = touch.filter(([, c]) => c >= Math.min(2, Math.max(...touch.map(x => x[1]))));
            const i = touch.length ? pick(best, rand)[0] : mine.length ? empty.map(e => [e, Math.min(...mine.map(j => dist(e, j, W)))]).sort((a, b) => a[1] - b[1])[0][0] : pick(empty, rand);
            m[i] = [o, 1]; got.push(i);
        } else if (!mine.length) {
            // 빈 땅이 다 찼는데 땅이 하나도 없는 주인(늦게 온 학생, 번호를 넘겨받은 학생): 가장 땅이 많은 주인의 칸 하나를 얻는다(R4-3: 끝까지 0점이던 것)
            const count = {};
            m.forEach(([w]) => { if (w !== '.' && w !== '~' && w !== o) count[w] = (count[w] || 0) + 1; });
            const rich = Object.keys(count).filter(w => count[w] > 1).sort((a, b) => count[b] - count[a])[0];
            if (!rich) break;
            const theirs = m.map((x, i) => i).filter(i => m[i][0] === rich).sort((a, b) => m[a][1] - m[b][1]);
            const i = theirs[0];
            m[i] = [o, 1]; got.push(i);
        } else {
            const low = mine.filter(i => m[i][1] < cap).sort((a, b) => m[a][1] - m[b][1]);
            if (!low.length) break;
            const i = pick(low.filter(j => m[j][1] === m[low[0]][1]), rand);
            m[i] = [o, m[i][1] + 1]; got.push(i);
        }
    }
    return got;
}
// 상대 땅 한 층을 되찾는다. 앞선 팀의 땅부터. 돌려주는 값 {i, foe, won} (won: 우리 땅이 됨, 아니면 성벽 한 층만 허묾)
function take(m, o, { W, H, rand, lead }) {
    const near = [];
    m.forEach(([w], i) => { if (w !== o && w !== '.' && w !== '~' && around(i, W, H).some(j => m[j][0] === o)) near.push(i); });
    let pool = near.length ? near : m.map((c, i) => i).filter(i => !['.', '~', o].includes(m[i][0]));
    if (!pool.length) return null;
    const ofLead = pool.filter(i => m[i][0] === lead); if (ofLead.length) pool = ofLead;
    const i = pick(pool, rand), foe = m[i][0], won = m[i][1] <= 1;
    m[i] = won ? [o, 1] : [foe, m[i][1] - 1];
    return { i, foe, won };
}
const sums = (m, n) => { const s = Array(n).fill(0); for (const [o, l] of m) { const k = ABC.indexOf(o); if (k >= 0 && k < n) s[k] += l; } return s; };

// 섬 만들기: 가장자리를 둥글게 깎은 육각 지도. 사람 수에 맞춘 크기
function island(land, rand) {
    const H = Math.max(6, Math.round(Math.sqrt(land * .72))), W = Math.ceil(land * 1.16 / H), m = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const dx = (x + (y % 2) / 2 - (W - .5) / 2) / (W / 2), dy = (y - (H - 1) / 2) / (H / 2);
        m.push([Math.abs(dx) ** 3 + Math.abs(dy) ** 3 > 1.02 + rand() * .1 ? '~' : '.', 0]);
    }
    return { W, H, m };
}

module.exports = {
    id: 'land',
    fields: ['#map'],
    events: ['double', 'lucky'],                 // lucky: 물음표에 꽝이 없고 별똥별과 되찾기가 잘 되는 시간
    start(players, c) {
        const team = c.cfg.mode === 'team', { W, H, m } = island(U.clamp(players.length * 5, 45, 150), c.rand);
        const opt = { W, H, cap: CAP[c.cfg.mode], rand: c.rand };
        // 시작 땅: 서로 가장 먼 자리부터 하나씩
        const owners = team ? [...Array(c.cfg.teams).keys()] : players.map(p => p.ix), seeds = [];
        const land = m.map((x, i) => i).filter(i => m[i][0] === '.' && around(i, W, H).filter(j => m[j][0] === '.').length >= 4);
        for (const o of owners) {
            const far = land.filter(i => m[i][0] === '.').map(i => [i, seeds.length ? Math.min(...seeds.map(s => dist(i, s, W))) : -dist(i, 0, W)]).sort((a, b) => b[1] - a[1]);
            const i = far.length ? far[0][0] : m.findIndex(x => x[0] === '.');
            if (i < 0) break;
            m[i] = [ABC[o], 1]; seeds.push(i);
        }
        if (team) for (const o of owners) grow(m, ABC[o], 2, opt);
        return { cfg: { W, H }, sets: { '#map': join(m) } };
    },
    late({ ix }, c) {
        if (c.cfg.mode === 'team') return {};
        const m = parse(c.h['#map']), got = grow(m, ABC[ix], 1, this.opt(c));
        return got.length ? { sets: { '#map': join(m) }, checks: { '#map': c.h['#map'] } } : {};
    },
    opt: c => ({ W: c.cfg.W, H: c.cfg.H, cap: CAP[c.cfg.mode], rand: c.rand }),
    me: (p, c) => ABC[c.cfg.mode === 'team' ? c.team : p.ix],
    win(p, c) { return { luck: p.luck || 0 }; },
    view(p, c) {
        const team = c.cfg.mode === 'team', sure = c.ev === 'lucky' || p.luck > 0;
        return { kind: 'land', mult: c.mult, sure, third: team ? 'take' : 'star' };
    },
    act(p, b, c) {
        const team = c.cfg.mode === 'team', o = this.me(p, c), before = c.h['#map'], m = parse(before), opt = this.opt(c);
        const behind = team ? c.low.team === c.team : p.sc < (c.low.med || 0), sure = c.ev === 'lucky' || p.luck > 0;
        const what = b.pick;
        U.check(['grow', 'mystery', team ? 'take' : 'star'].includes(what), 400, 'bad_act', '셋 가운데 하나를 골라 주세요.');
        let n = 0, got = [], lost = [], foe = null, miss = false;
        // 사람이 적은 팀은 가끔 한 칸을 더 얻는다(한 명 차이만큼)
        const size = team ? (c.h['#tn'] ? JSON.parse(String(c.h['#tn']).slice(2)) : []) : [];
        const extra = team && size[c.team] && c.rand() < Math.max(...size) / size[c.team] - 1 ? 1 : 0;
        if (what === 'grow') n = 1;
        else if (what === 'mystery') {
            const r = c.rand() * (sure ? .67 : 1) + (sure ? .33 : 0) + (behind ? .08 : 0);
            n = r < .33 ? 0 : r < .68 ? 1 : 3;
        } else if (what === 'star') n = c.rand() < (sure ? .5 : STAR.p + (behind ? .08 : 0)) ? STAR.n : sure ? 1 : 0;
        if (what === 'take') {
            if (sure || c.rand() < (behind ? TAKE.behind : TAKE.base)) {
                const s = sums(m, c.cfg.teams), lead = ABC[s.indexOf(Math.max(...s.map((v, i) => i === c.team ? -1 : v)))];
                for (let k = 0; k < c.mult; k++) {
                    const t = take(m, o, { ...opt, lead });
                    if (!t) break;
                    foe = ABC.indexOf(t.foe); (t.won ? got : lost).push(t.i);
                }
                if (!got.length && !lost.length) got = grow(m, o, 1, opt);   // 되찾을 땅이 없으면 넓힌다
            } else miss = true;
            if (extra) got.push(...grow(m, o, 1, opt));
        } else {
            miss = n === 0;
            got = grow(m, o, n * c.mult + extra, opt);
            if (team && n && !got.length) {   // 빈 땅도 없고 우리 성도 다 높으면 상대 땅을 되찾는다
                const t = take(m, o, { ...opt, lead: '' });
                if (t) { foe = ABC.indexOf(t.foe); (t.won ? got : lost).push(t.i); }
            }
        }
        // 허탕이면 다음번은 꼭 성공
        p.luck = miss ? 1 : what === 'grow' ? p.luck || 0 : 0;
        const gain = got.length + lost.length;
        p.sc += gain; p.best = Math.max(p.best, gain); if (foe !== null && got.length) p.took = (p.took || 0) + 1;
        const after = join(m);
        c.h['#map'] = after;
        return {
            done: true, out: { pick: what, gain, got, lost, miss, ...(foe !== null ? { foe } : {}) },
            checks: { '#map': before }, sets: { '#map': after },
            // 개인전 소식에는 땅 자리를 담지 않는다: 별명으로 누구 땅이 작은지 알아볼 수 없게(감사 B-M1)
            feed: gain ? { n: p.nick, v: gain, what, t: team ? c.team : -1, ...(team ? { at: got.concat(lost).slice(0, 12) } : {}), ...(foe !== null ? { foe } : {}) } : null
        };
    },
    settle: () => 0,
    // 개인전 점수는 지금 가진 땅, 팀전에서는 내가 넓힌 땅
    score(p, c) { return c.cfg.mode === 'team' ? p.sc : sums(parse(c.h['#map']), p.ix + 1)[p.ix]; },
    world(p, c) { return { map: c.h['#map'], W: c.cfg.W, H: c.cfg.H, own: ABC.indexOf(this.me(p, c)) }; },
    // 먹구름을 물리치면 모두에게 땅: 팀마다 3칸, 개인전은 저마다 1칸
    gift(players, c) {
        const m = parse(c.h['#map']), team = c.cfg.mode === 'team';
        for (const o of team ? [...Array(c.cfg.teams).keys()] : players.map(p => p.ix)) grow(m, ABC[o], team ? 3 : 1, this.opt(c));
        return { checks: { '#map': c.h['#map'] }, sets: { '#map': join(m) } };
    },
    board(rows, c) {
        const team = c.cfg.mode === 'team', m = parse(c.h['#map']), s = sums(m, team ? c.cfg.teams : rows.length ? Math.max(...rows.map(r => r.ix)) + 1 : 0);
        if (!team) for (const r of rows) r.sc = s[r.ix];   // 개인전 점수는 지금 가진 땅
        const b = { map: c.h['#map'], W: c.cfg.W, H: c.cfg.H, lanes: team ? s : [] };
        return b;
    },
    medal: p => p.took >= 4 ? ['땅 지킴이', `우리 팀 땅을 ${p.took}번 찾아왔어요`] : p.best >= 12 ? ['탐험가', `한 번에 땅 ${p.best}칸을 넓혔어요`] : null,
    result: (board, c) => { const m = parse(c.h['#map']); return { empty: m.filter(x => x[0] === '.').length, land: m.filter(x => x[0] !== '~').length }; },
    ABC, parse, join, grow, take, around, sums
};
