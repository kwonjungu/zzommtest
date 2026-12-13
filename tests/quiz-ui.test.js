'use strict';
// 퀴즈 화면의 계산 부분: 카드와 서버 문제 바꾸기, 게임용 모양, 분포와 순위, 남은 시간, 이어 풀기
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { cleanItem } = require('../lib/quiz');
const load = f => import(pathToFileURL(path.join(__dirname, '..', 'public', f)).href);

const MC = { type: 'mc', q: '꼭짓점 수는?', choices: ['2', '3', '4'], answer: 1, explain: '세 개', checked: true };
const OX = { type: 'ox', q: '물은 100도에서 끓는다', answer: 'O', checked: true };
const S1 = { type: 'short', q: '변이 다섯인 도형', answer: ['오각형', '5각형'], checked: true };
const S2 = { type: 'short', q: '변이 여섯인 도형', answer: ['육각형'], checked: true };
const PAIR = { type: 'pair', q: '낱말', pairs: [{ term: '씨앗', meaning: '싹이 트는 것' }, { term: '뿌리', meaning: '물을 빨아들이는 곳' }], checked: true };

test('카드로 바꿨다가 되돌려도 서버가 받는 같은 문제가 된다', async () => {
    const { toCard, toItem } = await load('quiz-make.js');
    for (const it of [MC, OX, S1, PAIR, { type: 'pair', q: '잎', answer: '양분을 만드는 곳', checked: true }]) {
        assert.deepStrictEqual(cleanItem(toItem(toCard(it)), 0), cleanItem(it, 0));
    }
});
test('AI 문제는 확인 필요로 들어오고 정답 글을 보기 번호로 바꾼다', async () => {
    const { toCard, toItem } = await load('quiz-make.js');
    const c = toCard({ kind: 'mc4', question: 'q', choices: ['가', '나', '다', '라'], answer: '다', pairs: null, explain: 'e', evidence: 'v', needsReview: true });
    assert.strictEqual(c.checked, false); assert.strictEqual(c.ans, 2); assert.strictEqual(c.evidence, 'v');
    assert.strictEqual(cleanItem(toItem(c), 0).checked, false);
});
test('빈 보기를 빼면 정답 번호도 따라간다', async () => {
    const { blankCard, toItem, problemOf } = await load('quiz-make.js');
    const c = { ...blankCard(), q: 'q', choices: ['가', '', '나', '다'], ans: 3 };
    assert.strictEqual(problemOf(c), null);
    assert.deepStrictEqual([toItem(c).choices, toItem(c).answer], [['가', '나', '다'], 2]);
});
test('빠진 칸을 짚어 준다', async () => {
    const { blankCard, problemOf } = await load('quiz-make.js');
    const b = blankCard();
    assert.strictEqual(problemOf(b).at, 'q');
    assert.strictEqual(problemOf({ ...b, q: 'q', choices: ['가', '', '', ''] }).at, 'c1');
    assert.strictEqual(problemOf({ ...b, q: 'q', choices: ['가', '가', '', ''], ans: 0 }).at, 'c1');
    assert.strictEqual(problemOf({ ...b, q: 'q', choices: ['가', '나', '', ''], ans: 3 }).at, 'a0');
    assert.strictEqual(problemOf({ ...blankCard('ox'), q: 'q' }).at, 'o0');
    assert.strictEqual(problemOf({ ...blankCard('short'), q: 'q', short: ' , ' }).at, 's');
    assert.strictEqual(problemOf({ ...blankCard('pair'), pairs: [{ term: '가', meaning: '' }] }).at, 'm0');
});
test('낱말 짝이 섞이면 나눠 담고, 한 종류면 그대로', async () => {
    const { splitForSave } = await load('quiz-make.js');
    assert.deepStrictEqual(splitForSave([MC, PAIR]), { main: [MC], words: [PAIR] });
    assert.deepStrictEqual(splitForSave([PAIR]), { main: [PAIR], words: [] });
});
test('게임용 모양: 보기 2~4개, 정답 번호가 맞고, 확인 안 한 문제는 뺀다', async () => {
    const { toGameItems } = await load('quiz-cards.js');
    const six = { type: 'mc', q: '여섯 보기', choices: ['a', 'b', 'c', 'd', 'e', 'f'], answer: 5, checked: true };
    const g = toGameItems({ items: [MC, OX, S1, S2, PAIR, six, { ...MC, checked: false }, { type: 'short', q: '3 더하기 4', answer: ['7'], checked: true }] });
    assert.strictEqual(g.length, 8);   // 낱말 짝은 낱말마다 한 문제
    for (const x of g) {
        assert.ok(x.options.length >= 2 && x.options.length <= 4, JSON.stringify(x));
        assert.strictEqual(new Set(x.options).size, x.options.length);
        assert.ok(Number.isInteger(x.answer) && x.options[x.answer] !== undefined);
    }
    const by = q => g.find(x => x.question.includes(q));
    assert.strictEqual(by('꼭짓점').options[by('꼭짓점').answer], '3'); assert.strictEqual(by('꼭짓점').why, '세 개');
    assert.strictEqual(by('다섯').options[by('다섯').answer], '오각형'); assert.ok(!by('다섯').options.includes('5각형'));
    assert.strictEqual(by('여섯 보기').options[by('여섯 보기').answer], 'f');
    assert.strictEqual(by('싹이 트는').options[by('싹이 트는').answer], '씨앗');
    assert.strictEqual(by('3 더하기').options[by('3 더하기').answer], '7');
    assert.deepStrictEqual(toGameItems({ items: [MC, S1, S2] }), toGameItems({ items: [MC, S1, S2] }), '같은 꾸러미는 같은 차례');
    assert.deepStrictEqual(toGameItems({ items: [S1] }), [], '틀린 보기를 만들 수 없으면 뺀다');
});
test('AI 모양도 확인 전에는 게임에 나가지 않는다', async () => {
    const { toGameItems } = await load('quiz-cards.js');
    const ai = { kind: 'ox', question: 'q', answer: 'X', needsReview: true };
    assert.deepStrictEqual(toGameItems([ai]), []);
    assert.deepStrictEqual(toGameItems([{ ...ai, needsReview: false }]), [{ question: 'q', options: ['O', 'X'], answer: 1 }]);
});
test('분포: 보기 차례 그대로, 많이 고른 답을 먼저 말한다', async () => {
    const { distRows, topLine } = await load('quiz-host.js');
    const rows = distRows(MC, 1, { 0: 5, 1: 2 });
    assert.deepStrictEqual(rows.map(r => r.n), [5, 2, 0]); assert.ok(rows[1].right);
    assert.match(topLine(MC, rows), /^1번에 가장 많이.*5명/);
    assert.match(topLine(MC, distRows(MC, 1, { 0: 2, 1: 2 })), /똑같이 2명/);
    const s = distRows(S1, S1.answer, { '오각형': 1, '5 각형': 2, '사각형': 1 });
    assert.strictEqual(s[0].right, true); assert.strictEqual(s[0].n, 3); assert.strictEqual(s.length, 2);
});
test('순위: 위 5명, 별명과 점수만, 같은 점수는 같은 등수', async () => {
    const { topFive } = await load('quiz-host.js');
    const t = topFive([1, 2, 3, 4, 5, 6, 7].map(no => ({ no, score: no === 7 ? 0 : no >= 5 ? 500 : no * 100, sid: 's' + no })), { 5: '토끼', 6: '거북' }, []);
    assert.strictEqual(t.length, 5); assert.deepStrictEqual(t.slice(0, 3).map(x => x.place), [1, 1, 3]);
    assert.deepStrictEqual(Object.keys(t[0]).sort(), ['nick', 'place', 'score']);
});
test('문제마다 맞힌 수를 센다', async () => {
    const { perItem } = await load('quiz-host.js');
    const r = perItem(2, [{ answers: { 0: { a: '1', ok: true } } }, { answers: { 0: { a: '0', ok: false }, 1: { a: 'O', ok: true } } }], 'self');
    assert.deepStrictEqual(r[0], { idx: 0, n: 2, ok: 1, dist: { 1: 1, 0: 1 } }); assert.strictEqual(r[1].n, 1);
});
test('마감 고르기: 이미 지난 시각은 없다', async () => {
    const { closeChoices } = await load('quiz-host.js');
    const late = new Date(2026, 11, 14, 22, 0).getTime(), list = closeChoices(late);
    assert.ok(list.every(([, t]) => t > late)); assert.ok(!list.some(([n]) => n.includes('오늘 밤')));
});
test('남은 시간: 기기 시계가 틀려도 문제가 열린 때부터 센다', async () => {
    const { makeClock } = await load('quiz-cards.js');
    let t = 0; const tick = () => t, d = { startAt: 100000, endAt: 120000 };
    const fast = makeClock(d, { fresh: true, now: 400000, tick });   // 시계가 5분 빠른 기기
    assert.strictEqual(fast.left(), 20000); t = 5000; assert.strictEqual(fast.left(), 15000); assert.ok(fast.sure);
    t = 0; assert.strictEqual(makeClock(d, { fresh: true, now: 101000, tick }).left(), 19000);
    const mid = makeClock(d, { now: 112000, tick }); assert.strictEqual(mid.left(), 8000); assert.ok(mid.sure);
    const odd = makeClock(d, { now: 400000, tick }); assert.strictEqual(odd.left(), 0); assert.ok(!odd.sure, '믿을 수 없으면 답을 막지 않는다');
});
test('이어 풀기: 안 푼 문제부터 한 바퀴', async () => {
    const { nextOpen, isRight } = await load('quiz-play.js');
    assert.strictEqual(nextOpen(3, {}), 0); assert.strictEqual(nextOpen(3, { 0: 1 }, 2), 1);
    assert.strictEqual(nextOpen(3, { 0: 1, 1: 1, 2: 1 }, 0), -1);
    assert.ok(isRight(S1, S1.answer, ' 5 각형')); assert.ok(isRight(MC, 1, '1')); assert.ok(!isRight(OX, 'O', null));
});
test('결과 표: 번호 차례, 안 들어온 학생도 보이고, 뺀 문제는 정답률에서 뺀다', async () => {
    const { gridOf, classRate, hardOnes, runItems } = await load('quiz-results.js');
    const run = { mode: 'self', count: 3, voided: [2], items: [{ type: 'ox', q: 'a' }, { type: 'ox', q: 'b' }, { type: 'ox', q: 'c' }] };
    const st = [{ id: 'sb', no: 4, answers: { 0: { a: 'O', ok: true }, 1: { a: 'O', ok: false }, 2: { a: 'O', ok: false } } }, { id: 'sa', no: 2, answers: { 0: { a: 'O', ok: true }, 1: { a: 'X', ok: true } } }];
    const rows = gridOf(run, st, [{ id: '2', nick: '별' }, { id: '4', nick: '달' }, { id: '7', nick: '해' }, { id: '9', nick: '' }]);
    assert.deepStrictEqual(rows.map(r => [r.no, r.nick, r.done]), [[2, '별', 2], [4, '달', 3], [7, '해', 0]]);
    assert.strictEqual(classRate(run, rows), 75); assert.strictEqual(classRate(run, []), null);
    assert.deepStrictEqual(hardOnes(run, st), [1]);
    const quiz = { items: [{ type: 'ox', q: 'a', answer: 'O' }, { type: 'ox', q: '고친 문제', answer: 'O' }] };
    assert.deepStrictEqual(runItems(quiz, run).map(i => i.answer), ['O', undefined, undefined], '원본을 고쳤으면 원본 정답을 쓰지 않는다');
    assert.strictEqual(runItems(quiz, run, [{ reveal: [{ answer: 'O' }, { answer: 'X' }, { answer: 'O' }] }])[1].answer, 'X');
});
test('만든 문제에서 고른 수만큼 고르게 뽑고, 난이도와 생활 표시를 잃지 않는다', async () => {
    const { pickCount, toCard, toItem } = await load('quiz-make.js');
    assert.deepStrictEqual(pickCount([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 5), [1, 3, 5, 7, 9]); assert.deepStrictEqual(pickCount([1, 2], 5), [1, 2]);
    const c = toCard({ kind: 'ox', question: 'q', answer: 'O', level: '도전', everyday: true });
    assert.deepStrictEqual([toItem(c).level, toItem(c).everyday], ['도전', true]); assert.ok(!('level' in toItem(toCard({ kind: 'ox', question: 'q', answer: 'O' }))));
});
test('꾸러미마다 지금 할 일', async () => {
    const { stageOf } = await load('quiz-course.js');
    assert.strictEqual(stageOf({ items: [{ checked: false }] }, { status: 'closed' }), 'check'); assert.strictEqual(stageOf({ items: [MC] }, null), 'give');
    assert.strictEqual(stageOf({ items: [MC] }, { status: 'open' }), 'open'); assert.strictEqual(stageOf({ items: [MC] }, { status: 'closed' }), 'done');
});
test('실시간 집계 배열은 객관식 보기와 O, X 순서대로 보여 준다', async () => {
    const { distRows } = await load('quiz-host.js');
    assert.deepStrictEqual(distRows(MC, 1, [0, 3, 2]).map(r => r.n), [0, 3, 2]);
    assert.deepStrictEqual(distRows(OX, 'O', [0, 4]).map(r => [r.key, r.n, r.right]), [['O', 0, true], ['X', 4, false]]);
});
test('순위는 뒤쪽 두 명을 늘 뺀다: 작은 반에서 꼴찌가 드러나지 않는다', async () => {
    const { topFive } = await load('quiz-host.js');
    const st = n => Array.from({ length: n }, (_, i) => ({ no: i + 1, score: 100 - i }));
    assert.deepStrictEqual([1, 2, 3, 4, 9, 30].map(n => topFive(st(n), {}, []).length), [1, 1, 1, 2, 5, 5]);
    assert.strictEqual(topFive(null, {}, [{ nick: '가', score: 9 }, { nick: '나', score: 5 }]).length, 2, '서버가 준 순위는 그대로');
});
test('결과 첫 화면에 쓰는 문제별 줄: 많이 틀린 것부터, 별명이 없다', async () => {
    const { itemLines } = await load('quiz-results.js');
    const run = { mode: 'self', count: 4, voided: [3] }, a = ok => ({ a: 'O', ok });
    const st = [{ no: 1, answers: { 0: a(true), 1: a(false), 3: a(false) } }, { no: 2, answers: { 0: a(true), 1: a(true), 3: a(false) } }];
    const rows = itemLines(run, st, [{ q: 'ㄱ' }, { q: 'ㄴ' }, { q: 'ㄷ' }, { q: 'ㄹ' }]);
    assert.deepStrictEqual(rows.map(r => [r.idx, r.rate, r.out]), [[1, 50, false], [0, 100, false], [2, null, false], [3, 0, true]]);
    assert.deepStrictEqual(Object.keys(rows[0]).sort(), ['hard', 'idx', 'n', 'ok', 'out', 'q', 'rate']); assert.ok(rows[0].hard && !rows[1].hard);
});
