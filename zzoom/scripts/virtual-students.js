'use strict';
// 가상 학생: 브라우저 없이 dev-game 서버의 실제 API 로 들어와 문제를 푼다. 맞힐지 여부는 JEV 에 묻는다.
// 사용: node scripts/dev-game.js 3325  를 띄운 뒤  node scripts/virtual-students.js [주소=http://127.0.0.1:3325] [첫 번호=2] [수=29] [최대 초=600]
//   선생님 화면에서 게임이 끝나면(판 상태 end) 기록을 찍고 끝난다.
// JEV 에는 영어로 짧은 상태만 보낸다(학생 이름과 문제 글은 보내지 않음). 2초 안에 답이 없거나 실패하면 성격별 고정 확률로 정한다.
const { spawn } = require('node:child_process');
const os = require('node:os'), path = require('node:path');
// jev 명령: 윈도에서는 jev 가 sh 스크립트라 cmd 가 못 돌린다. 그래서 JEV 저장소(JEV_HOME, 기본 ~/hermes-jev-skills)에서 python -m jevkit 로 부른다
const JEV = process.platform === 'win32'
    ? Object.assign(['python', '-m', 'jevkit'], { opt: { cwd: process.env.JEV_HOME || path.join(os.homedir(), 'hermes-jev-skills'), windowsHide: true } })
    : Object.assign(['jev'], { opt: {} });

const [BASE = 'http://127.0.0.1:3325', FROM = '2', COUNT = '29', MAX_SEC = '600'] = process.argv.slice(2);
const sid = no => 's' + String(no).padStart(12, '0');
const sleep = ms => new Promise(r => setTimeout(r, ms));
// 성격: 맞힐 고정 확률(대신 정할 때), 생각하는 시간(초), 맞힌 뒤 모험 좋아함
const KINDS = [
    { name: 'careful', en: 'careful and steady', p: .85, think: [5, 12], risk: .3 },
    { name: 'hasty', en: 'careless and fast', p: .55, think: [1, 4], risk: .8 },
    { name: 'guesser', en: 'guesses without reading', p: .35, think: [1, 3], risk: .6 },
    { name: 'slow', en: 'slow reader but tries hard', p: .7, think: [7, 12], risk: .2 }
];
const LEVEL = ['easy', 'medium', 'hard'];
const JEV_WAIT = 2000, JEV_MAX = 12;  // 2초 넘으면 대신 정함. 동시에 띄우는 JEV 는 12개까지
const stat = { jev: 0, jevOk: 0, jevLate: 0, jevFail: 0, jevMs: [], waited: [], fallback: 0, calls: 0, errors: {}, ms: [], answers: 0, right: 0, acts: 0 };
let running = 0;

// JEV 프로세스 하나. 결과 맞힐 확률(0~1) 또는 null
function askJev(state) {
    if (running >= JEV_MAX) return Promise.resolve(null);
    running++; stat.jev++;
    const t0 = Date.now();
    return new Promise(res => {
        let out = '';
        const p = spawn(JEV[0], [...JEV.slice(1), 'ask', '--timeout', '20'], JEV.opt);
        p.stdout.on('data', d => { out += d; });
        p.on('error', () => res(null));
        p.on('close', () => {
            running--; stat.jevMs.push(Date.now() - t0);
            try { const j = JSON.parse(out), a = j.answers.right, v = Number(a.p ?? a.noul ?? a.value); res(Number.isFinite(v) ? v : null); }
            catch { res(null); }
        });
        p.stdin.end(JSON.stringify({ state, questions: [{ id: 'right', type: 'noul', instructions: 'This student answers this question correctly' }] }));
    });
}
// JEV 는 문제를 받자마자 부르고, 생각하는 시간(think)이 끝난 뒤 2초까지만 더 기다린다
async function decide(kind, level, left, think) {
    const state = `Grade 4 student, ${kind.en}. Question difficulty: ${level}. Time left: ${Math.max(0, Math.round(left / 1000))} s.`;
    const job = askJev(state), t0 = Date.now();
    await sleep(think);
    let got = null;
    if (job) got = await Promise.race([job.then(v => ({ v })), sleep(JEV_WAIT).then(() => null)]);
    if (got && got.v !== null) { stat.jevOk++; stat.waited.push(Date.now() - t0 - think); return Math.random() < got.v; }
    if (job) { if (got) stat.jevFail++; else stat.jevLate++; }
    stat.fallback++;
    return Math.random() < kind.p;
}

async function main() {
    const { lid, rid, items } = await (await fetch(BASE + '/dev/items')).json();
    const level = q => { const i = items.findIndex(x => x.question === q); return LEVEL[i % 3]; };
    const read = async () => (await (await fetch(`${BASE}/dev/read?doc=class_lessons/${lid}/quiz/game`)).json()).data;
    const call = async (no, gid, path, body = {}) => {
        const t0 = Date.now(); stat.calls++;
        const r = await fetch(`${BASE}/api/lessons/${lid}/games/${gid}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Test-Student': `${rid}:${no}:${sid(no)}:1` }, body: JSON.stringify(body) }).catch(() => null);
        stat.ms.push(Date.now() - t0);
        if (!r) { stat.errors.network = (stat.errors.network || 0) + 1; return {}; }
        const j = await r.json();
        if (!r.ok) stat.errors[`${r.status} ${j.error}`] = (stat.errors[`${r.status} ${j.error}`] || 0) + 1;
        return j;
    };
    const stop = Date.now() + Number(MAX_SEC) * 1000;
    let gid = null;
    // 판이 열리기를 기다린다
    while (Date.now() < stop) { const g = await read(); if (g && g.status !== 'end') { gid = g.gid; break; } await sleep(1000); }
    if (!gid) return console.log('열린 게임이 없어요');
    console.log('게임', gid, '가상 학생', COUNT, '명');
    const students = Array.from({ length: Number(COUNT) }, (_, k) => ({ no: Number(FROM) + k, kind: KINDS[k % KINDS.length] }));
    let ended = false, gameDoc = null;
    const watcher = (async () => { while (!ended && Date.now() < stop) { const g = await read(); gameDoc = g; if (g?.gid === gid && g.status === 'end') ended = true; await sleep(1000); } ended = true; })();
    await Promise.all(students.map(async ({ no, kind }) => {
        await sleep(Math.random() * 3000);
        let me = (await call(no, gid, 'join')).me;
        while (!ended) {
            if (!me || me.status === 'ready' || me.status === 'pause') { await sleep(1500); me = (await call(no, gid, 'join')).me; continue; }
            if (me.status !== 'run') break;
            if (me.play) {
                await sleep(800 + Math.random() * 1500);
                const p = me.play, b = p.kind === 'boat' ? { do: p.next && Math.random() < kind.risk + (p.lv < 3 ? .3 : 0) ? 'puff' : 'float' } : { pick: Math.random() < kind.risk ? (Math.random() < .5 ? 'mystery' : p.third) : 'grow' };
                const r = await call(no, gid, 'act', { turn: me.turn, n: p.n, ...b }); stat.acts++;
                me = r.me || (await call(no, gid, 'join')).me;
                continue;
            }
            const it = items.find(x => x.question === me.item.question), [lo, hi] = kind.think;
            const right = await decide(kind, level(it.question), (gameDoc?.endAt || 0) - Date.now(), me.item.wait + (lo + Math.random() * (hi - lo)) * 1000);
            const wrong = it.options.map((_, i) => i).filter(i => i !== it.answer && !me.item.off.includes(i));
            const choice = right || !wrong.length ? it.answer : wrong[Math.floor(Math.random() * wrong.length)];
            const r = await call(no, gid, 'answer', { turn: me.turn, choice }); stat.answers++; if (r.correct) stat.right++;
            me = r.me || (await call(no, gid, 'join')).me;
        }
    }));
    await watcher;
    const ms = stat.ms.sort((a, b) => a - b), q = f => ms[Math.min(ms.length - 1, Math.floor(ms.length * f))] || 0, jm = stat.jevMs.sort((a, b) => a - b);
    console.log(`서버 호출 ${stat.calls}번, 응답 중앙값 ${q(.5)}ms, 95% ${q(.95)}ms, 최대 ${ms[ms.length - 1] || 0}ms`);
    console.log('오류', JSON.stringify(stat.errors));
    console.log(`답 ${stat.answers}번(맞힘 ${stat.right}), 고르기 ${stat.acts}번`);
    console.log(`JEV 호출 ${stat.jev}번: 쓰임 ${stat.jevOk}, 늦음 ${stat.jevLate}, 실패 ${stat.jevFail}, 걸린 시간 중앙값 ${jm[Math.floor(jm.length / 2)] || 0}ms 최대 ${jm[jm.length - 1] || 0}ms. 고정 확률로 정함 ${stat.fallback}번`);
    process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
