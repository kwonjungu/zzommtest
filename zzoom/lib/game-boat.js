'use strict';
// 게임 규칙 1: 두둥실 방울배. 맞히면 방울을 분다. 크게 불수록 점수가 크지만 터질 수 있다. 띄운 방울이 배를 달까지 올린다.
//   개인전: 반 전체가 배 한 척을 함께 올리고, 순위표는 저마다 띄운 점수
//   팀전: 팀마다 배 한 척. 가장 높이 오른 배가 이긴다
// 빼앗기는 일이 없다. 터져도 방금 불던 방울만 사라지고 물방울 5점은 받는다. 규칙 모양은 docs/GAME.md 6장.
const U = require('./shared/util');

const VAL = [0, 10, 20, 35, 55, 80, 120];        // 몇 번 불었는지에 따른 점수(1번은 맞히자마자 공짜)
const POP = [0, .10, .18, .26, .34, .42];        // 그 크기에서 한 번 더 불 때 터질 가능성
const MAX = 6, DROP = 5, KING = 5;               // 가장 큰 방울, 터졌을 때 물방울 점수, 왕방울이 모두에게 주는 점수
const PER_MIN = 115;                             // 한 사람이 1분에 이만큼 띄우면 끝날 때쯤 달에 닿는다(모의 시험으로 맞춘 값)
const BOSS_GIFT = 20;
const lane = c => c.cfg.mode === 'team' ? c.team : 0;

module.exports = {
    id: 'boat',
    fields: ['#l0', '#l1', '#l2', '#l3'],
    events: ['double', 'safe'],                  // safe: 방울이 안 터지는 시간
    VAL, POP,
    start(players, c) {
        const lanes = c.cfg.teams || 1;
        return { cfg: { goal: Math.max(150, Math.round(players.length / lanes * c.minutes * PER_MIN)) }, sets: {} };
    },
    late: () => ({}),
    // 맞힘: 방울 종류와 터질 크기를 서버가 미리 뽑는다. cap 은 응답에 담지 않는다
    win(p, c) {
        const behind = c.cfg.mode === 'team' ? c.low.team === c.team : p.sc < (c.low.med || 0);
        const special = p.st % 3 === 0 || c.rand() < (behind ? .42 : .2);   // 세 문제 잇달아 맞히면 꼭, 뒤처졌으면 더 자주
        let k = 'plain';
        if (special) { const pool = ['gold', 'strong', ...((c.low.ids || []).length > 1 ? ['share'] : [])]; k = pool[Math.floor(c.rand() * pool.length)]; }
        let cap = 1;
        while (cap < MAX && !(c.rand() < (k === 'strong' && cap < 4 ? 0 : POP[cap]))) cap++;
        return { k, lv: 1, cap };
    },
    value: (p, c, lv = p.play.lv) => VAL[lv] * (p.play.k === 'gold' ? 2 : 1) * c.mult,
    view(p, c) {
        const { k, lv } = p.play;
        return { kind: 'boat', k, lv, now: this.value(p, c), next: lv < MAX ? this.value(p, c, lv + 1) : 0, safe: c.ev === 'safe' || (k === 'strong' && lv < 4) };
    },
    act(p, b, c) {
        const { k, lv, cap } = p.play, f = '#l' + lane(c);
        if (b.do === 'puff') {
            U.check(lv < MAX, 409, 'max', '가장 큰 방울이에요. 띄워 주세요.');
            if (lv >= cap && c.ev !== 'safe') {
                p.sc += DROP;
                return { done: true, out: { pop: true, gain: DROP }, incr: { [f]: DROP } };
            }
            p.play.lv = lv + 1; p.play.cap = Math.max(cap, lv + 1);
            return { done: false, out: { puff: true } };
        }
        U.check(b.do === 'float', 400, 'bad_act', '더 불거나 띄워 주세요.');
        const gain = this.value(p, c), king = lv === MAX, incr = { [f]: gain };
        p.sc += gain; p.best = Math.max(p.best, lv);
        const feed = { n: p.nick, v: gain, lv, k, t: c.cfg.mode === 'team' ? c.team : -1 }, out = { float: true, gain };
        if (king) { incr['#gift'] = KING; feed.king = 1; out.king = true; }
        if (k === 'share') {   // 나눔 방울: 같은 편 친구(점수가 낮은 쪽부터) 한 명도 같은 점수
            const pool = (c.low.ids || []).filter(([sid, t]) => sid !== c.sid && (c.cfg.mode !== 'team' || t === c.team));
            const to = pool[Math.floor(c.rand() * Math.ceil(pool.length / 2))];
            if (to) { incr['x:' + to[0]] = gain; incr[f] = gain * 2; feed.to = to[2]; out.to = to[2]; p.gave = (p.gave || 0) + 1; }
        }
        return { done: true, out, incr, feed };
    },
    // 시간이 다 됐을 때 불던 방울은 그대로 띄워 준다
    settle(p, c) { return this.value(p, { ...c, mult: 1 }); },
    laneField: team => '#l' + (team || 0),
    world(p, c) { return { lift: Math.round((Number(c.h['#l' + lane(c)]) || 0) / c.cfg.goal * 100) }; },
    gift: () => ({ incr: { '#gift': BOSS_GIFT } }),
    board(rows, c) {
        const n = c.cfg.teams || 1, raw = Array.from({ length: n }, (_, i) => Number(c.h['#l' + i]) || 0);
        // 사람이 한 명 적은 팀은 그만큼 높이 쳐 준다(평균으로 견줌)
        const size = Array.from({ length: n }, (_, i) => rows.filter(r => n === 1 || r.team === i).length), avg = rows.length / n;
        return { lanes: raw.map((v, i) => Math.round(v / c.cfg.goal * (n > 1 && size[i] ? avg / size[i] : 1) * 1000) / 10) };
    },
    medal: p => p.gave >= 3 ? ['나눔이', `친구에게 방울을 ${p.gave}번 나눠 줬어요`] : p.best === MAX ? ['방울 장인', '왕방울을 띄웠어요'] : null,
    result: board => ({ lift: Math.max(...board.lanes) })
};
