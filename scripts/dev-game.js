'use strict';
// 퀴즈 게임 점검용 서버: 가짜 저장소에 게임 라우터만 붙인다. Firebase 와 로그인 없이 화면 모듈 둘을 바로 띄운다. 127.0.0.1 에만 연다.
// 사용: node scripts/dev-game.js [포트, 기본 3325] [학생 수, 기본 30]
//   선생님 큰 화면  http://localhost:3325/dev/host
//   학생 화면       http://localhost:3325/dev/play?no=1
//   흉내 학생       http://localhost:3325/dev/bots?from=5&n=26   (서버 안에서 n명이 실제 API 로 문제를 푼다)
const path = require('node:path');
const express = require('express');
const { createFakeFb } = require('../tests/fakes/fake-fb');
const { createFakeRedis } = require('../tests/fakes/fake-redis');
const { createFakeAuth } = require('../tests/fakes/fake-auth');
const { assertLessonWritable } = require('../lib/lessons');
const G = require('../lib/game');

const PORT = Number(process.argv[2]) || 3325, N = Number(process.argv[3]) || 30;
const RID = 'rdevgamedevg1', LID = 'ldevgamedevg1', sid = no => 's' + String(no).padStart(12, '0');
const NICKS = '토끼 거북 바다 별빛 구름 호랑이 다람쥐 무지개 햇살 고래 펭귄 부엉이 딸기 수박 번개 파도 여우 사과 은하수 솜사탕 단풍 노을 도토리 해바라기 참새 자두 이슬 소나기 달팽이 하늘'.split(' ');
const ITEMS = [
    ['우리나라의 수도는?', ['부산', '서울', '대전', '광주'], 1, '서울은 대한민국의 수도예요.'], ['7 곱하기 8은?', ['54', '56', '63', '48'], 1, '7이 8번이면 56이에요.'],
    ['식물이 햇빛으로 양분을 만드는 일은?', ['광합성', '소화', '증발', '호흡'], 0, '잎의 엽록체에서 일어나요.'], ['세 변의 길이가 모두 같은 삼각형은?', ['직각삼각형', '정삼각형', '둔각삼각형'], 1, '정삼각형은 세 각도 모두 60도예요.'],
    ['물은 0도에서 언다.', ['O', 'X'], 0, ''], ['훈민정음을 만든 임금은?', ['태조', '정조', '세종', '영조'], 2, '세종이 1443년에 만들었어요.'], ['지구는 태양 둘레를 돈다.', ['O', 'X'], 0, '한 바퀴 도는 데 1년이 걸려요.'],
    ['1시간은 몇 분일까?', ['30분', '60분', '100분'], 1, ''], ['곤충의 다리는 몇 개일까?', ['4개', '6개', '8개', '10개'], 1, '거미는 다리가 8개라 곤충이 아니에요.'], ['분수 1/2과 같은 것은?', ['2/4', '1/3', '3/4', '2/3'], 0, '위와 아래에 2를 곱하면 2/4예요.'],
    ['소리가 가장 빨리 전해지는 곳은?', ['공기', '물', '쇠'], 2, '단단한 물질에서 더 빨라요.'], ['우리나라에서 가장 큰 섬은?', ['울릉도', '거제도', '제주도', '강화도'], 2, '']
].map(([question, options, answer, why]) => ({ question, options, answer, why }));

const fb = createFakeFb(), redis = createFakeRedis(), seats = {};
for (let no = 1; no <= N; no++) { seats[no] = { ver: 1, sid: sid(no) }; fb.docs.set(`class_rooms/${RID}/seats/${no}`, { nick: NICKS[no - 1] || '친구' + no }); }
fb.docs.set(`class_rooms/${RID}`, { owner: 't1' }); fb.docs.set('class_teachers/t1', { consentVer: require('../lib/auth').CONSENT_VER });
fb.docs.set(`class_rooms/${RID}/access/now`, { liveLid: LID, seats });
fb.docs.set(`class_lessons/${LID}`, { rid: RID, status: 'live', openedAt: Date.now(), closeAt: Date.now() + 3 * 3600000 });

const app = express();
app.use('/api', G.createRouter({ fb, redis, auth: createFakeAuth({ fb }), lessonGuard: assertLessonWritable }));
app.use('/api', require('../server').errorHandler);
app.get('/dev/read', async (req, res) => res.json({ data: await fb.get(String(req.query.doc)) }));
// ?sheet=1: 수업 화면처럼 가득 찬 시트(dialog) 안에, ?cover=1: 학생 수업 화면을 덮는 칸(.quiz-cover) 안에 띄운다
const wrap = q => q.sheet ? '<dialog id="dlg" class="sheet sheet--full"><div class="sheet-head"><h2>퀴즈 게임</h2><button class="btn-plain" type="button">닫기</button></div><div id="view"></div></dialog>'
    : q.cover ? '<div class="lesson"><section class="quiz-cover" id="view"></section></div>' : '<div id="view"></div>';
const page = (title, script, q = {}) => `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/ui-teach.css"><link rel="stylesheet" href="/ui-board.css"><link rel="stylesheet" href="/ui-game.css"></head><body><header class="topbar"><a class="brand" href="#">쭘 수업</a></header>${wrap(q)}<script type="module">
const lid = ${JSON.stringify(LID)};
const req = h => async (m, p, b) => { const r = await fetch('/api' + p, { method: m, headers: { 'Content-Type': 'application/json', ...h }, body: JSON.stringify(b || {}) }).catch(() => { throw Object.assign(new Error('인터넷 연결을 확인해 주세요.'), { status: 0 }); }); const j = await r.json(); if (!r.ok) throw Object.assign(new Error(j.message), { status: r.status, code: j.error }); return j; };
const watchDoc = async (doc, ok) => { let last, dead = false; const tick = async () => { if (dead) return; try { const t = await (await fetch('/dev/read?doc=' + doc)).text(); if (t !== last && !dead) { last = t; ok(JSON.parse(t).data); } } catch (e) { /* 다음에 */ } setTimeout(tick, 300); }; tick(); return () => { dead = true; }; };
document.getElementById('dlg')?.showModal();
${script}</script></body></html>`;
app.get('/dev/host', (req, res) => res.send(page('큰 화면', `import { mountGameHost } from '/game-host.js'; window.g = mountGameHost(document.getElementById('view'), { lid, api: { teacherCall: req({ 'X-Test-Teacher': 't1' }), watchDoc }, items: ${JSON.stringify(ITEMS)}, title: '복습', onEnd: () => { document.title = '수업으로'; } });`, req.query)));
app.get('/dev/play', (req, res) => { const no = Math.max(1, Number(req.query.no) || 1); res.send(page('학생 ' + no, `import { mountGamePlay } from '/game-play.js'; window.g = mountGamePlay(document.getElementById('view'), { lid, sid: '${sid(no)}', no: ${no}, api: { studentCall: req({ 'X-Test-Student': '${RID}:${no}:${sid(no)}:1' }), watchDoc } });`, req.query)); });
// 화면 시험이 정답을 고를 수 있게(점검 서버에만 있음)
app.get('/dev/answers', (req, res) => res.json(Object.fromEntries(ITEMS.map(i => [i.question, i.answer]))));
app.get('/dev/items', (req, res) => res.json({ lid: LID, rid: RID, items: ITEMS }));   // scripts/virtual-students.js 가 정답과 보기 수를 안다
app.get('/dev/bots', (req, res) => {
    const from = Number(req.query.from) || 5, n = Number(req.query.n) || 26, speed = Number(req.query.speed) || 1;
    for (let no = from; no < from + n && no <= N; no++) bot(no, speed);
    res.json({ ok: true });
});
async function bot(no, speed) {
    const sleep = ms => new Promise(r => setTimeout(r, ms / speed)), skill = .5 + Math.random() * .45;
    const call = async (gid, p, b) => { const r = await fetch(`http://127.0.0.1:${PORT}/api/lessons/${LID}/games/${gid}/${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Test-Student': `${RID}:${no}:${sid(no)}:1` }, body: JSON.stringify(b || {}) }); return r.json(); };
    for (;;) {
        const g = fb.docs.get(G.gamePath(LID));
        if (!g || g.status === 'end') { await sleep(1500); continue; }
        await sleep(Math.random() * 3000);
        let me = (await call(g.gid, 'join')).me;
        while (me?.status === 'run') {
            if (me.play) {
                await sleep(1200 + Math.random() * 1800);
                const b = me.play.kind === 'boat' ? { do: me.play.next && Math.random() < .68 ? 'puff' : 'float' } : { pick: ['grow', 'mystery', me.play.third][Math.floor(Math.random() * 3)] };
                me = (await call(g.gid, 'act', { turn: me.turn, n: me.play.n, ...b })).me;
            } else {
                await sleep(me.item.wait + 3000 + Math.random() * 6000);
                const it = ITEMS.find(i => i.question === me.item.question);
                me = (await call(g.gid, 'answer', { turn: me.turn, choice: Math.random() < skill ? it.answer : (it.answer + 1) % it.options.length })).me;
            }
        }
        await sleep(1500);
    }
}
app.use(express.static(path.join(__dirname, '..', 'public')));
app.listen(PORT, '127.0.0.1', () => console.log(`dev-game http://localhost:${PORT}/dev/host  /dev/play?no=1  /dev/bots?from=5&n=26`));
