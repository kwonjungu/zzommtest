'use strict';
// 퀴즈 화면 점검용 흉내 서버. dev-fake.js 에 퀴즈 서버(lib/quiz, lib/quiz-gen)와 점검 쪽을 더해 띄운다(CLASS_FEATURES=quiz 를 켠 것과 같다).
// 사용: node scripts/dev-quiz.js [포트, 기본 3326] [--no-tally] [--no-ai]
//   /dev/quiz.html#teacher                선생님: 만들기와 진행
//   /dev/quiz.html#student=<코드>&<별명>   학생: 풀기
//   /dev/quiz.html#course (수업 안), #home (수업 밖)   퀴즈 홈, 결과
//   /dev/quiz.html#cards                  낱말 카드
// AI 는 부르지 않는다. 넣은 글에서 문장을 골라 만든 가짜 응답을 lib/quiz-gen.js 의 fetch 자리에 넣는다.
// tallyRouter 는 서버에 아직 없는 '응답 수와 보기별 분포' 길이다. lib/quiz.js 에 그대로 옮길 수 있게 썼다.
const path = require('node:path');
const Module = require('node:module');
const express = require('express');
const U = require('../lib/shared/util');
const quiz = require('../lib/quiz'), gen = require('../lib/quiz-gen'), rooms = require('../lib/rooms');

const flags = new Set(process.argv.filter(a => a.startsWith('--')));
const port = process.argv.slice(2).find(a => /^\d+$/.test(a)) || '3326';

// 교사: 지금 문항에 몇 명이 무엇을 냈는지. 원표(Redis)를 읽기만 한다. 짧은 답은 낸 글 그대로라 교사에게만 준다
function tallyRouter({ fb, redis, auth }) {
    const r = express.Router();
    r.get('/rooms/:rid/quizzes/:qid/runs/:runId/tally', auth.teacher(), auth.ownRoom(), async (req, res, next) => {
        try {
            const { rid, qid, runId } = req.params, idx = Number(req.query.idx);
            U.check(U.ID_RE.test(qid) && U.ID_RE.test(runId), 404, 'not_found', '회차가 없습니다.');
            const run = await fb.get(`class_rooms/${rid}/quizzes/${qid}/runs/${runId}`);
            U.check(run, 404, 'not_found', '회차가 없습니다.');
            U.check(Number.isInteger(idx) && idx >= 0 && idx < run.count, 400, 'bad_idx', '문항 번호가 올바르지 않습니다.');
            const all = (await redis.hgetall(quiz.ballotKey(rid, qid, runId, idx))) || {}, dist = {};
            let answered = 0;
            for (const [f, v] of Object.entries(all)) { const p = f.startsWith('s:') ? quiz.parseVal(v) : null; if (p) { answered++; dist[p.ans] = (dist[p.ans] || 0) + 1; } }
            res.json({ idx, answered, dist });
        } catch (e) { next(e); }
    });
    return r;
}

// 가짜 Solar: 넣은 글의 문장을 근거로 종류마다 문항을 만든다
async function fakeSolar(url, { body }) {
    const text = JSON.parse(body).messages[1].content.split('"""')[1].trim();
    const s = text.split(/(?<=[.!?])\s+|\n+/).map(x => x.trim()).filter(x => x.length > 8), at = i => s[i % s.length];
    const items = [
        { kind: 'mc4', question: '식물이 햇빛으로 양분을 만드는 일을 무엇이라고 하나요?', choices: ['광합성', '증산 작용', '호흡', '꽃가루받이'], answer: '광합성', pairs: null, explain: '햇빛과 물, 이산화 탄소로 양분을 만들어요.', evidence: at(0) },
        { kind: 'ox', question: '뿌리는 물을 빨아들인다.', choices: null, answer: 'O', pairs: null, explain: '뿌리는 물과 양분을 빨아들여요.', evidence: at(1) },
        { kind: 'short', question: '잎 뒷면에 있는 작은 구멍의 이름은?', choices: null, answer: '기공', pairs: null, explain: '기공으로 물이 수증기가 되어 나가요.', evidence: at(2) },
        { kind: 'mc4', question: '자료에 없는 문제', choices: ['가', '나', '다', '라'], answer: '가', pairs: null, explain: '', evidence: '넣은 글에 없는 문장이라 서버가 버린다' }
    ];
    await new Promise(r => setTimeout(r, 1800));
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items }) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }) };
}

const PAGE = `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>퀴즈 화면 점검</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css">
<link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/ui-quiz.css">
<style>#box{height:calc(100dvh - var(--topbar-h));overflow:auto;display:flex}</style></head><body>
<header class="topbar"><span class="brand">쭘 수업</span><div class="topbar-right" id="topbar-right"></div></header><main id="box"></main><div id="toast" class="toast" role="status" hidden></div>
<script type="module">
import * as api from '/api.js';
import { mountQuizMaker, toGameItems } from '/quiz-make.js';
import { mountQuizHost } from '/quiz-host.js';
import { mountQuizPlay } from '/quiz-play.js';
import { mountCourseware } from '/quiz-course.js';
import { mountWordCards } from '/quiz-cards.js';
const box = document.getElementById('box'), q = location.hash.slice(1);
let part = null; const put = p => { part = p; window.part = p; };
window.toGameItems = toGameItems;
if (q === 'cards') put(mountWordCards(box, { kid: true, cards: [['씨앗','싹이 터서 자라는 것'],['뿌리','물을 빨아들이는 곳'],['줄기','물이 지나는 길'],['잎','양분을 만드는 곳'],['꽃','씨를 만드는 곳'],['열매','씨를 감싸는 것']].map(([front, back]) => ({ front, back })) }));
else if (q.startsWith('course') || q === 'home') {
  await api.googleSignIn();
  const s = await api.teacherSession(), room = s.rooms[0], lid = q === 'home' ? '' : (await api.openLesson(room.rid)).lid;
  if (lid) await api.teacherEnterRoom(room.rid, lid);
  put(mountCourseware(box, { rid: room.rid, room, api, lid, onPlay: r => { window.run = r; fetch('/dev/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(r) }); } }));
}
else if (q.startsWith('teacher')) {
  await api.googleSignIn();
  const s = await api.teacherSession(), rid = s.rooms[0].rid, { lid } = await api.openLesson(rid);
  await api.teacherEnterRoom(rid, lid);
  const maker = qid => { part?.destroy(); put(mountQuizMaker(box, { lid, rid, qid, api, onDone: d => { window.done = d; host(d.qid); } })); };
  const host = (qid, runId) => { part?.destroy(); put(mountQuizHost(box, { lid, rid, qid, runId, api, onRun: r => { window.run = r; fetch('/dev/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(r) }); }, onEnd: r => { window.ended = r; maker(); } })); };
  window.host = host; window.maker = maker;
  maker();
} else {
  const [code, nick] = q.replace('student=', '').split('&');
  let p = await api.studentResume().catch(() => null);
  if (!p) p = await api.join(code, decodeURIComponent(nick || '별빛'));
  const sid = (await api.classClaims()).sid, lid = p.lid;
  let on = '';
  const look = async () => { const r = await (await fetch('/dev/run')).json(); const k = r?.runId || 'live'; if (k !== on) { on = k; part?.destroy(); put(mountQuizPlay(box, { lid, rid: p.rid, sid, no: p.no, run: r, api })); } setTimeout(look, 500); };
  look();
}
</script></body></html>`;

// dev-fake.js 는 만들 때 라우터 목록을 정해 둔다. rooms 라우터 자리에 퀴즈 라우터를 함께 끼워 넣어 그 파일을 고치지 않고 쓴다
let runNow = null;
const roomsRouter = rooms.createRouter;
rooms.createRouter = deps => {
    const r = express.Router();
    r.use(roomsRouter(deps));
    r.use(quiz.createRouter(deps));
    // 문항 난이도(level)와 생활 예시(everyday)는 서버에 막 더해지는 칸이다. 이 가지의 서버가 아직 주지 않으면 흉내 낸다
    r.post('/rooms/:rid/quiz/generate', (req, res, next) => {
        const json = res.json.bind(res), lv = ['쉬움', '보통', '도전'];
        res.json = b => json(b && b.items ? { ...b, items: b.items.map((it, i) => ({ level: lv[i % 3], everyday: i === 2, ...it })) } : b);
        next();
    });
    if (!flags.has('--no-ai')) r.use(gen.createRouter({ ...deps, env: { ...process.env, UPSTAGE_API_KEY: 'fake' }, fetchImpl: fakeSolar }));
    if (!flags.has('--no-tally')) r.use(tallyRouter(deps));
    return r;
};
const load = Module._load;   // express 를 만드는 순간 점검 쪽을 먼저 붙인다
Module._load = function (id, ...rest) {
    const real = load.call(this, id, ...rest);
    if (id !== 'express' || !String(rest[0]?.filename || '').endsWith('dev-fake.js')) return real;
    return Object.assign(() => {
        const app = real();
        app.get('/dev/quiz.html', (req, res) => res.type('html').send(PAGE));
        app.get('/dev/run', (req, res) => res.json(runNow));
        app.post('/dev/run', real.json(), (req, res) => { runNow = req.body; res.json({ ok: true }); });
        // 그림은 디자인 가지에 있다. 이 가지에 없으면 옆 폴더 것을 읽기만 한다
        app.use('/assets', real.static(path.join(__dirname, '..', '..', 'zzoom-class', 'public', 'assets')));
        return app;
    }, real);
};
if (require.main === module) { process.argv[2] = port; require('./dev-fake.js'); }
module.exports = { tallyRouter };
