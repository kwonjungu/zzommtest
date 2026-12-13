'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createFakeFb } = require('./fakes/fake-fb');
const { createFakeRedis } = require('./fakes/fake-redis');
const { createPurge, schoolYearStart, stageKey, roomKeysKey } = require('../lib/purge');
const { K } = require('../lib/shared/redis');

const DAY = 86400000;
const T0 = Date.UTC(2026, 11, 12, 3);   // 2026-12-12 12:00 KST
const RID = 'rabcdefabcdef', RID2 = 'rzzzzzzzzzzzz';
const LID = 'labcdefabcdef', LID_NEW = 'lnewnewnewnew';
const S1 = 'saaaaaaaaaaaa', S2 = 'sbbbbbbbbbbbb', S_OLD = 'soldoldoldold';

function setup({ t = T0 } = {}) {
    let clock = t;
    const now = () => clock;
    const fb = createFakeFb({ now }), redis = createFakeRedis({ now });
    const set = (p, d) => fb.docs.set(p, d);
    // 반: 2026-03 에 만듦(지금 학년도)
    set(`class_rooms/${RID}`, { name: '6-1', owner: 'u1', seats: 3, createdAt: Date.UTC(2026, 2, 5) });
    set(`class_rooms/${RID}/access/now`, { liveLid: '', seats: { 1: { ver: 1, sid: S1 }, 2: { ver: 3, sid: S2 } } });
    set(`class_rooms/${RID}/tasks/t1abcdefg`, { title: '그림 과제' });
    set(`class_rooms/${RID}/tasks/t1abcdefg/subs/${S1}`, { kind: 'draw', copy: [1, 2] });
    // 40일 전에 닫힌 수업: 하위 모음과 두 단계 아래 mine. S_OLD 는 번호를 넘긴 옛 학생(권한 문서에는 없고 부모 문서도 없음, sids 에만)
    set(`class_lessons/${LID}`, { rid: RID, status: 'ended', closeAt: t - 40 * DAY, sids: [S_OLD] });
    for (const sub of ['people', 'strokes', 'shown', 'chat', 'polls', 'hands', 'quiz']) for (let n = 0; n < 3; n++) set(`class_lessons/${LID}/${sub}/d${sub}${n}xx`, { n });
    for (const sid of [S1, S2, S_OLD]) for (let n = 0; n < 5; n++) set(`class_lessons/${LID}/mine/${sid}/strokes/k${n}aaaaaa`, { n });
    set(`class_lessons/${LID}/mine/${S1}`, { no: 1 });   // 부모 문서가 있는 sid 와 없는 sid 를 섞음
    // 각자 쪽 지우기 세대 문서(감사 F7): 부모가 지워지면 다시 찾을 수 없으므로 mine 단계에서 함께 지워야 한다
    for (const sid of [S1, S_OLD]) set(`class_lessons/${LID}/mine/${sid}/pages/p1`, { epoch: 2, at: t - 41 * DAY });
    // 최근 수업(남아야 함)
    set(`class_lessons/${LID_NEW}`, { rid: RID, status: 'ended', closeAt: t - 2 * DAY });
    set(`class_lessons/${LID_NEW}/strokes/x1aaaaaaa`, { n: 1 });
    // 쭘 자료(절대 건드리면 안 됨)
    set('zzoom_meetings/mabcdefabcdef', { status: 'live', expiresAt: 0 });
    set('zzoom_meetings/mabcdefabcdef/chat/c1aaaaaaa', { t: 'hi' });
    return { fb, redis, now, tick: ms => { clock += ms; } };
}
const under = (fb, prefix) => [...fb.docs.keys()].filter(p => p.startsWith(prefix));

test('학년도 시작 계산(한국 시각 3월 1일)', () => {
    assert.strictEqual(schoolYearStart(T0), Date.UTC(2026, 2, 1) - 9 * 3600000);
    assert.strictEqual(schoolYearStart(Date.UTC(2027, 1, 20)), Date.UTC(2026, 2, 1) - 9 * 3600000);   // 2월은 아직 지난 학년도
    assert.strictEqual(schoolYearStart(Date.UTC(2027, 1, 28, 15, 30)), Date.UTC(2027, 2, 1) - 9 * 3600000); // 3월 1일 00:30 KST
});

test('30일 지난 수업은 하위 모음과 mine/{sid} 까지 모두 지우고, 최근 수업과 반 자료와 쭘은 남긴다', async () => {
    const { fb, redis, now } = setup();
    // 판서 장부는 lib/strokes.js ledger 와 같은 count, person 두 해시(감사 3차 L2)
    await redis.hset(K.strokes(LID, 'count'), { all: 12, 'shared/p1': 5 }); await redis.hset(K.strokes(LID, 'person'), { 'shared/p1#0|n1': 3 });
    await redis.set('zz:code:mabcdefabcdef', 'keep');
    const P = createPurge({ fb, redis, now });
    const out = await P.run({ budgetMs: 60000 });
    assert.deepStrictEqual(under(fb, `class_lessons/${LID}`), []);
    assert.ok(fb.docs.has(`class_lessons/${LID_NEW}`) && fb.docs.has(`class_lessons/${LID_NEW}/strokes/x1aaaaaaa`));
    assert.ok(fb.docs.has(`class_rooms/${RID}/tasks/t1abcdefg/subs/${S1}`), '그림 과제 제출 사본은 학년도 끝까지 남는다');
    assert.strictEqual(under(fb, 'zzoom_meetings').length, 2);
    assert.deepStrictEqual((await redis.hgetall(K.strokes(LID, 'count'))) || {}, {}, '판서 장부 count 지움(L2)');
    assert.deepStrictEqual((await redis.hgetall(K.strokes(LID, 'person'))) || {}, {}, '판서 장부 person 지움(L2)');
    assert.strictEqual(await redis.get('zz:code:mabcdefabcdef'), 'keep');
    assert.strictEqual(out.lessonsQueued, 1); assert.strictEqual(out.left, 0);
    assert.strictEqual(await redis.get(stageKey(LID)), null);
});

test('시간 상한에 걸리면 단계와 sid 위치를 남기고 다음 실행이 이어서 끝낸다', async () => {
    const { fb, redis, now, tick } = setup();
    const P = createPurge({ fb, redis, now });
    // list 를 부를 때마다 시계를 1초 보내 시간 상한(2.5초)에 일찍 걸리게 한다
    const origList = fb.list.bind(fb);
    fb.list = async (...a) => { tick(1000); return origList(...a); };
    const out1 = await P.run({ budgetMs: 2500 });
    assert.strictEqual(out1.timedOut, true);
    const stage = await redis.get(stageKey(LID));
    assert.match(String(stage), /^mine\|s[a-z0-9]{12}$/, '단계와 sid 위치 기록: ' + stage);
    assert.ok(under(fb, `class_lessons/${LID}`).length > 0, '아직 남은 것이 있다');
    fb.list = origList;
    const out2 = await P.run({ budgetMs: 60000 });
    assert.strictEqual(out2.timedOut, false);
    assert.deepStrictEqual(under(fb, `class_lessons/${LID}`), []);
    assert.strictEqual(await redis.get(stageKey(LID)), null);
    assert.strictEqual(out2.left, 0);
});

test('되풀이 실행은 안전하다(이미 지운 것을 다시 지워도 오류 없음)', async () => {
    const { fb, redis, now } = setup();
    const P = createPurge({ fb, redis, now });
    await P.purgeLesson(LID, now() + 60000);
    await redis.set(stageKey(LID), 'subs|');
    assert.strictEqual(await P.purgeLesson(LID, now() + 60000), true);
    assert.strictEqual(await P.purgeLesson(LID, now() + 60000), true);
});

test('지난 학년도 반은 dm/{sid}/msgs, 과제와 제출, 퀴즈 회차까지 지우고 그 반 수업도 지운다', async () => {
    const t = Date.UTC(2027, 2, 2, 3);   // 2027-03-02 KST, 새 학년도
    const { fb, redis, now } = setup({ t });
    const set = (p, d) => fb.docs.set(p, d);
    // 지금 학년도 반(남아야 함)
    set(`class_rooms/${RID2}`, { name: '새 반', owner: 'u2', seats: 2, createdAt: Date.UTC(2027, 2, 1, 1) });
    set(`class_rooms/${RID}/seats/1`, { nick: '토끼' });
    set(`class_rooms/${RID}/notices/n1aaaaaaa`, { t: '공지' });
    set(`class_rooms/${RID}/notices/n1aaaaaaa/reads/${S1}`, { at: 1 });
    set(`class_rooms/${RID}/dm/${S1}/msgs/m1aaaaaaa`, { t: 'a' });   // 부모 문서 없음(권한 문서로 찾음)
    set(`class_rooms/${RID}/dm/${S_OLD}`, { no: 2 });
    set(`class_rooms/${RID}/dm/${S_OLD}/msgs/m2aaaaaaa`, { t: 'b' });
    set(`class_rooms/${RID}/quizzes/q1aaaaaaa`, { title: '퀴즈' });
    set(`class_rooms/${RID}/quizzes/q1aaaaaaa/runs/u1aaaaaaa`, { open: true });
    set(`class_rooms/${RID}/quizzes/q1aaaaaaa/runs/u1aaaaaaa/students/${S2}`, { score: 3 });
    await redis.hset(roomKeysKey(RID), { 'class:code:abc': 1, 'zz:evil': 1 });
    await redis.set('class:code:abc', JSON.stringify({ rid: RID, no: 1 }));
    await redis.set('zz:evil', 'keep');
    await redis.set(K.block(RID, 2), 1);
    const P = createPurge({ fb, redis, now });
    const out = await P.run({ budgetMs: 60000 });
    assert.strictEqual(out.roomsQueued, 1);
    assert.deepStrictEqual(under(fb, `class_rooms/${RID}`), [], '반 아래 모두 지움: ' + under(fb, `class_rooms/${RID}`).join(','));
    assert.deepStrictEqual(under(fb, `class_lessons/${LID_NEW}`), [], '그 반의 최근 수업도 반과 함께 지움');
    assert.ok(fb.docs.has(`class_rooms/${RID2}`));
    assert.strictEqual(await redis.get('class:code:abc'), null);
    assert.strictEqual(await redis.get(K.block(RID, 2)), null);
    assert.strictEqual(await redis.get('zz:evil'), 'keep', 'class: 아닌 키는 목록에 있어도 지우지 않는다');
    assert.strictEqual(under(fb, 'zzoom_meetings').length, 2);
});

test('class_ 밖 경로는 지우기를 거절한다', async () => {
    const { fb, redis, now } = setup();
    const P = createPurge({ fb, redis, now });
    await assert.rejects(() => P.purgeLesson('../zzoom_meetings/x', now() + 1000), /class_ 밖/);
    await assert.rejects(() => P.purgeRoom('mabcdefabcdef', now() + 1000), /class_ 밖/);
    assert.strictEqual(fb.docs.has('zzoom_meetings/mabcdefabcdef'), true);
});

test('감사 3차 L3: 마지막 로그인 뒤 1년 지난 교사는 반과 동의 기록과 인증 기록을 지우고, 최근 교사는 남긴다', async () => {
    const { fb, redis, now } = setup();
    const t = now();
    const OLD = 'uidold0001', NEW = 'uidnew0001', R_OLD = 'roldroldrold1';
    await fb.set(`class_teachers/${OLD}`, { name: '옛', consentVer: 1, lastLoginAt: t - 400 * 86400000 });
    await fb.set(`class_teachers/${NEW}`, { name: '새', consentVer: 1, lastLoginAt: t - 10 * 86400000 });
    await fb.set(`class_rooms/${R_OLD}`, { name: '옛 반', owner: OLD, seats: 2, createdAt: t - 10 * 86400000 });
    await fb.set(`class_rooms/${R_OLD}/access/now`, { liveLid: '', seats: { 1: { ver: 1, sid: 'saaaaaaaaaaaa' } } });
    await fb.set(`class_rooms/${R_OLD}/seats/1`, { nick: '하나' });
    await redis.hset(K.roomCodes(R_OLD), { 1: 'abc' }); await redis.set(K.code('abc'), JSON.stringify({ rid: R_OLD, no: 1 }));
    const out = await createPurge({ fb, redis, now }).run({ budgetMs: 60000 });
    assert.strictEqual(out.teachersRemoved, 1);
    assert.strictEqual(fb.docs.has(`class_teachers/${OLD}`), false);
    assert.strictEqual(fb.docs.has(`class_teachers/${NEW}`), true);
    assert.ok((fb.calls.authDeleted || []).includes(OLD), '인증 기록 삭제');
    assert.ok(!(fb.calls.authDeleted || []).includes(NEW));
    assert.strictEqual(await redis.get(K.code('abc')), null, '학생 코드 색인 지움');
    assert.deepStrictEqual(under(fb, `class_rooms/${R_OLD}`), [], '반과 하위 모음은 같은 실행의 대기열 처리가 지움');
});

test('감사 4차 M2: 인증 기록 삭제가 실패하면 다시 시도 목록에 남기고, 다음 실행이 다시 지운다', async () => {
    const { fb, redis, now } = setup();
    const t = now();
    const OLD = 'uidold0002';
    await fb.set(`class_teachers/${OLD}`, { name: '옛', consentVer: 1, lastLoginAt: t - 400 * 86400000 });
    const real = fb.deleteAuthUser;
    let fails = 2;   // 탈퇴 처리와 같은 실행 안의 다시 시도까지 실패
    fb.deleteAuthUser = async uid => { if (fails-- > 0) throw Object.assign(new Error('일시 장애'), { code: 'gcp_error' }); return real(uid); };
    const { AUTH_RETRY_KEY } = require('../lib/rooms');
    await createPurge({ fb, redis, now }).run({ budgetMs: 60000 });
    assert.strictEqual(fb.docs.has(`class_teachers/${OLD}`), false, '동의 기록은 지움');
    assert.ok(Object.keys((await redis.hgetall(AUTH_RETRY_KEY)) || {}).includes(OLD), '실패한 uid 를 다시 시도 목록에 남김');
    assert.ok(!(fb.calls.authDeleted || []).includes(OLD));
    const out = await createPurge({ fb, redis, now }).run({ budgetMs: 60000 });
    assert.strictEqual(out.authRetried, 1);
    assert.ok((fb.calls.authDeleted || []).includes(OLD), '다음 실행에서 인증 기록 삭제');
    assert.deepStrictEqual(Object.keys((await redis.hgetall(AUTH_RETRY_KEY)) || {}), []);
});

test('감사 5차 N1: 다시 시도 목록의 교사가 그 사이 다시 동의했으면 인증 기록을 지우지 않고 목록에서만 뺀다', async () => {
    const { fb, redis, now } = setup();
    const { AUTH_RETRY_KEY } = require('../lib/rooms');
    const BACK = 'uidback0003';
    await redis.hset(AUTH_RETRY_KEY, { [BACK]: now() - 86400000 });
    await fb.set(`class_teachers/${BACK}`, { name: '돌아온', consentVer: 1, lastLoginAt: now() });   // 다시 동의함(살아 있는 계정)
    const out = await createPurge({ fb, redis, now }).run({ budgetMs: 60000 });
    assert.ok(!(fb.calls.authDeleted || []).includes(BACK), '살아 있는 계정의 인증 기록은 지우지 않음');
    assert.strictEqual(out.authKept, 1);
    assert.deepStrictEqual(Object.keys((await redis.hgetall(AUTH_RETRY_KEY)) || {}), [], '목록에서는 뺌');
    assert.strictEqual(fb.docs.has(`class_teachers/${BACK}`), true);
});

// ===== T02 C-T02-8: 새 Redis 자료(투표 원표, 퀴즈 정답과 원표, 퀴즈 생성 캐시) 정리 =====
const purgeMod = require('../lib/purge');
const polls = require('../lib/polls');
const quiz = require('../lib/quiz');
const quizGen = require('../lib/quiz-gen');

test('T02 L: 정리 작업의 키 이름이 lib/polls.js, lib/quiz.js 와 같다', () => {
    assert.strictEqual(purgeMod.pollKey('lx', 'px'), polls.voteKey('lx', 'px'));
    assert.strictEqual(purgeMod.quizKeyKey('rx', 'qx', 'ux'), quiz.keyKey('rx', 'qx', 'ux'));
    assert.strictEqual(purgeMod.quizBallotKey('rx', 'qx', 'ux', 3), quiz.ballotKey('rx', 'qx', 'ux', 3));
    // pollcount 는 polls.js 에 함수가 없어 소스 글자로 대조한다
    const src = require('fs').readFileSync(require.resolve('../lib/polls.js'), 'utf8');
    assert.ok(src.includes('`class:pollcount:${lid}`') && purgeMod.pollCountKey('L') === 'class:pollcount:L');
    // 퀴즈 생성 캐시는 원문 해시라 이름으로 다시 만들 수 없다: class: 로 시작해야 반 색인(roomKeysKey) 등록 뒤 정리 대상이 된다
    const qsrc = require('fs').readFileSync(require.resolve('../lib/quiz-gen.js'), 'utf8');
    assert.ok(qsrc.includes('`class:quizgen:${rid}:${h}`'), 'quiz-gen 캐시 키 모양이 바뀌면 정리 등록 방식도 다시 본다');
    assert.strictEqual(typeof quizGen.cacheKey, 'function');
});

test('T02 L: 수업 정리는 그 수업의 투표 원표와 문항 수 장부를 지우고, 다른 수업의 원표와 쭘 키는 남긴다', async () => {
    const { fb, redis, now } = setup();
    for (const pid of ['pa1aaaaaa', 'pa2aaaaaa']) {
        fb.docs.set(`class_lessons/${LID}/polls/${pid}`, { kind: 'mc' });
        await redis.hset(polls.voteKey(LID, pid), { '#status': 'closed', [`v:${S1}`]: '1' });
    }
    await redis.set(`class:pollcount:${LID}`, 2);
    await redis.hset(polls.voteKey(LID_NEW, 'pkeepkeep'), { '#status': 'open' });
    await redis.set('zz:vote:keep', 'keep');
    await createPurge({ fb, redis, now }).run({ budgetMs: 60000 });
    for (const pid of ['pa1aaaaaa', 'pa2aaaaaa']) assert.deepStrictEqual(await redis.hgetall(polls.voteKey(LID, pid)), null, '원표 지움 ' + pid);
    assert.strictEqual(await redis.get(`class:pollcount:${LID}`), null);
    assert.ok(await redis.hgetall(polls.voteKey(LID_NEW, 'pkeepkeep')), '30일 안 된 수업의 원표는 남김');
    assert.strictEqual(await redis.get('zz:vote:keep'), 'keep');
    assert.deepStrictEqual(under(fb, `class_lessons/${LID}/polls`), []);
});

test('T02 L: 반 정리는 퀴즈 정답 키와 문항별 원표, 반 색인에 등록된 생성 캐시를 지우고 다른 반 것은 남긴다', async () => {
    const t = Date.UTC(2027, 2, 2, 3);   // 새 학년도라 RID(2026-03 생성)가 지울 대상
    const { fb, redis, now } = setup({ t });
    const set = (p, d) => fb.docs.set(p, d);
    set(`class_rooms/${RID2}`, { name: '새 반', owner: 'u2', seats: 2, createdAt: Date.UTC(2027, 2, 1, 1) });
    set(`class_rooms/${RID}/quizzes/q1aaaaaaa`, { title: '퀴즈' });
    set(`class_rooms/${RID}/quizzes/q1aaaaaaa/runs/u1aaaaaaa`, { mode: 'live', count: 3 });
    set(`class_rooms/${RID}/quizzes/q1aaaaaaa/runs/u2aaaaaaa`, { mode: 'self' });   // count 없는 옛 회차
    await redis.set(quiz.keyKey(RID, 'q1aaaaaaa', 'u1aaaaaaa'), JSON.stringify([{ a: 1 }]));
    for (let i = 0; i < 3; i++) await redis.hset(quiz.ballotKey(RID, 'q1aaaaaaa', 'u1aaaaaaa', i), { '#end': '1' });
    await redis.hset(quiz.ballotKey(RID, 'q1aaaaaaa', 'u2aaaaaaa', 7), { '#end': '1' });
    const cache = `class:quizgen:${RID}:deadbeef`;
    await redis.set(cache, '{}');
    await redis.hset(roomKeysKey(RID), { [cache]: 1 });   // 등록 방식 제안: quiz-gen 이 캐시를 쓸 때 반 색인에 넣는다
    const keepKey = quiz.keyKey(RID2, 'q9aaaaaaa', 'u9aaaaaaa');
    await redis.set(keepKey, '[]');
    await createPurge({ fb, redis, now }).run({ budgetMs: 60000 });
    assert.strictEqual(await redis.get(quiz.keyKey(RID, 'q1aaaaaaa', 'u1aaaaaaa')), null, '정답 키 지움');
    for (let i = 0; i < 3; i++) assert.strictEqual(await redis.hgetall(quiz.ballotKey(RID, 'q1aaaaaaa', 'u1aaaaaaa', i)), null, '원표 지움 q' + i);
    assert.strictEqual(await redis.hgetall(quiz.ballotKey(RID, 'q1aaaaaaa', 'u2aaaaaaa', 7)), null, 'count 없는 회차도 원표 지움');
    assert.strictEqual(await redis.get(cache), null, '반 색인에 등록된 생성 캐시 지움');
    assert.deepStrictEqual(await redis.get(keepKey), [], '다른 반 정답 키는 남김(가짜 Redis 는 JSON 을 객체로 돌려줌)');
    assert.deepStrictEqual(under(fb, `class_rooms/${RID}`), []);
});

test('T02 L: 교사 탈퇴(1년 미사용 정리)도 그 반의 퀴즈와 투표 Redis 자료까지 지운다', async () => {
    const { fb, redis, now } = setup();
    const t = now(), OLD = 'uidold0002', R_OLD = 'roldroldrold2', L_OLD = 'loldoldoldol2';
    await fb.set(`class_teachers/${OLD}`, { name: '옛', consentVer: 1, lastLoginAt: t - 400 * DAY });
    await fb.set(`class_rooms/${R_OLD}`, { name: '옛 반', owner: OLD, seats: 1, createdAt: t - 10 * DAY });
    await fb.set(`class_rooms/${R_OLD}/access/now`, { liveLid: '', seats: {} });
    await fb.set(`class_rooms/${R_OLD}/quizzes/q1aaaaaaa/runs/u1aaaaaaa`, { count: 1 });
    await fb.set(`class_rooms/${R_OLD}/quizzes/q1aaaaaaa`, { title: 'q' });
    await fb.set(`class_lessons/${L_OLD}`, { rid: R_OLD, status: 'ended', closeAt: t - DAY });
    await fb.set(`class_lessons/${L_OLD}/polls/pz1aaaaaa`, { kind: 'ox' });
    await redis.set(quiz.keyKey(R_OLD, 'q1aaaaaaa', 'u1aaaaaaa'), '[]');
    await redis.hset(quiz.ballotKey(R_OLD, 'q1aaaaaaa', 'u1aaaaaaa', 0), { '#end': '1' });
    await redis.hset(polls.voteKey(L_OLD, 'pz1aaaaaa'), { '#status': 'open' });
    await redis.set(`class:pollcount:${L_OLD}`, 1);
    const out = await createPurge({ fb, redis, now }).run({ budgetMs: 60000 });
    assert.strictEqual(out.teachersRemoved, 1);
    assert.strictEqual(await redis.get(quiz.keyKey(R_OLD, 'q1aaaaaaa', 'u1aaaaaaa')), null);
    assert.strictEqual(await redis.hgetall(quiz.ballotKey(R_OLD, 'q1aaaaaaa', 'u1aaaaaaa', 0)), null);
    assert.strictEqual(await redis.hgetall(polls.voteKey(L_OLD, 'pz1aaaaaa')), null, '탈퇴 교사 반의 수업 투표 원표');
    assert.strictEqual(await redis.get(`class:pollcount:${L_OLD}`), null);
    assert.deepStrictEqual(under(fb, `class_lessons/${L_OLD}`), []);
});

// ---- 초기 앱(MVP-CONTRACT, M1-F): 자료 파일, 수업 순서와 자료 목록과 준비한 질문, 멈춘 업로드, 등록된 원표 ----
const { lessonKeysKey } = require('../lib/purge');
const files = fb => [...(fb.__objects || [])];
async function listAll(fb, prefix) { const { items } = await fb.storage.list(prefix, { max: 10000 }); return items.map(i => i.name); }

test('M1-F: 수업 정리는 class/{rid}/{lid}/ 자료 파일과 plan, assets, drafts 를 지우고 다른 수업 자료와 쭘 파일은 남긴다', async () => {
    const { fb, redis, now } = setup();
    const set = (p, d) => fb.docs.set(p, d);
    set(`class_lessons/${LID}/plan/main`, { items: [{ id: 'i1', kind: 'page', assetId: 'aaaaaaaaaaaaa', n: 1, pageNo: 1 }], ver: 3 });
    set(`class_lessons/${LID}/assets/aaaaaaaaaaaaa`, { status: 'ready', pages: 2, at: now() - 41 * DAY });
    set(`class_lessons/${LID}/drafts/q1aaaaaaa`, { kind: 'ox', text: '?' });
    fb.put(`class/${RID}/${LID}/aaaaaaaaaaaaa/p1.webp`, 100, 'image/webp');
    fb.put(`class/${RID}/${LID}/aaaaaaaaaaaaa/t1.webp`, 10, 'image/webp');
    fb.put(`class/${RID}/${LID_NEW}/bbbbbbbbbbbbb/p1.webp`, 100, 'image/webp');   // 최근 수업(남아야 함)
    fb.put('zzoom/mabcdefabcdef/u1/p001.webp', 100, 'image/webp');              // 쭘(절대 건드리면 안 됨)
    const P = createPurge({ fb, redis, now });
    await P.enqueue(LID);
    assert.strictEqual(await P.purgeLesson(LID, now() + 60000), true);
    assert.deepStrictEqual(await listAll(fb, `class/${RID}/${LID}/`), []);
    assert.deepStrictEqual(await listAll(fb, `class/${RID}/${LID_NEW}/`), [`class/${RID}/${LID_NEW}/bbbbbbbbbbbbb/p1.webp`]);
    assert.deepStrictEqual(await listAll(fb, 'zzoom/'), ['zzoom/mabcdefabcdef/u1/p001.webp']);
    for (const sub of ['plan', 'assets', 'drafts']) assert.deepStrictEqual(under(fb, `class_lessons/${LID}/${sub}`), [], sub);
});

test('M1-F: 주입한 storage.removePrefix(prefix) 가 있으면 그것으로 수업 자료 접두사를 지운다', async () => {
    const { fb, redis, now } = setup();
    const removed = [];
    const P = createPurge({ fb, redis, now, storage: { removePrefix: async p => { removed.push(p); } } });
    assert.strictEqual(await P.purgeLesson(LID, now() + 60000), true);
    assert.deepStrictEqual(removed, [`class/${RID}/${LID}/`]);
});

test('M1-F: 반 정리는 class/{rid}/ 아래 자료를 모두 지운다(수업 문서가 먼저 사라진 경우까지)', async () => {
    const { fb, redis, now } = setup();
    fb.put(`class/${RID}/lgonegonegone/a1/p1.webp`, 100, 'image/webp');   // 수업 문서가 이미 없는 자료
    fb.put(`class/${RID2}/lxxxxxxxxxxxx/a1/p1.webp`, 100, 'image/webp');  // 다른 반(남아야 함)
    const P = createPurge({ fb, redis, now });
    assert.strictEqual(await P.purgeRoom(RID, now() + 60000), true);
    assert.deepStrictEqual(await listAll(fb, `class/${RID}/`), []);
    assert.deepStrictEqual(await listAll(fb, `class/${RID2}/`), [`class/${RID2}/lxxxxxxxxxxxx/a1/p1.webp`]);
});

test('M1-F: 하루 넘게 uploading 으로 멈춘 자료는 파일과 문서를 지우고, 다 올린 자료와 방금 시작한 업로드는 남긴다', async () => {
    const { fb, redis, now } = setup();
    const set = (p, d) => fb.docs.set(p, d);
    set(`class_lessons/${LID_NEW}/assets/astuckstucks1`, { status: 'uploading', at: now() - 2 * DAY });
    set(`class_lessons/${LID_NEW}/assets/areadyready11`, { status: 'ready', at: now() - 2 * DAY });
    set(`class_lessons/${LID_NEW}/assets/afreshfresh11`, { status: 'uploading', at: now() - 3600000 });
    set(`class_lessons/${LID_NEW}/assets/adroppeddrop1`, { status: 'dropped', at: now() - 3600000 });   // L13: 할당은 이미 돌려줬고 파일만 못 지운 것
    fb.put(`class/${RID}/${LID_NEW}/adroppeddrop1/p1.webp`, 100, 'image/webp');
    fb.put(`class/${RID}/${LID_NEW}/astuckstucks1/p1.webp`, 100, 'image/webp');
    fb.put(`class/${RID}/${LID_NEW}/areadyready11/p1.webp`, 100, 'image/webp');
    fb.put(`class/${RID}/${LID_NEW}/afreshfresh11/p1.webp`, 100, 'image/webp');
    const out = await createPurge({ fb, redis, now }).run({ budgetMs: 60000 });
    assert.strictEqual(out.stuckUploads, 2);
    assert.strictEqual(fb.docs.has(`class_lessons/${LID_NEW}/assets/astuckstucks1`), false);
    assert.ok(fb.docs.has(`class_lessons/${LID_NEW}/assets/areadyready11`));
    assert.ok(fb.docs.has(`class_lessons/${LID_NEW}/assets/afreshfresh11`));
    assert.deepStrictEqual((await listAll(fb, `class/${RID}/${LID_NEW}/`)).sort(),
        [`class/${RID}/${LID_NEW}/afreshfresh11/p1.webp`, `class/${RID}/${LID_NEW}/areadyready11/p1.webp`]);
});

test('M1-F: 수업 색인 class:lessonkeys:<lid> 에 등록된 원표 키(문서 쓰기 전에 실패한 것)도 지운다(T2-L 틈)', async () => {
    const { fb, redis, now } = setup();
    const orphan = `class:poll:${LID}:porphanorphan1`;
    await redis.set(orphan, '1');
    await redis.hset(lessonKeysKey(LID), { [orphan]: 1, 'zz:notmine': 1 });
    await redis.set('zz:notmine', '1');
    const P = createPurge({ fb, redis, now });
    assert.strictEqual(await P.purgeLesson(LID, now() + 60000), true);
    assert.strictEqual(await redis.get(orphan), null);
    assert.strictEqual(await redis.get(lessonKeysKey(LID)), null);
    assert.strictEqual(await redis.get('zz:notmine'), 1);   // class: 밖 키는 등록돼 있어도 안 지움
});

test('U-D3-2: 반 정리는 다음 수업 준비함(prep/main, assets, drafts)과 class/{rid}/prep/ 파일까지 지우고 다른 반 준비함은 남긴다', async () => {
    const { fb, redis, now } = setup();
    const set = (p, d) => fb.docs.set(p, d);
    for (const rid of [RID, RID2]) {
        set(`class_rooms/${rid}/prep/main`, { items: [{ id: 'pabcdefg', kind: 'page', assetId: 'aabcdefabcdefab', n: 1, pageNo: 1, tab: 't0' }], ver: 2, nextPageNo: 2 });
        set(`class_rooms/${rid}/prep/main/assets/aabcdefabcdefab`, { name: '자료', pages: 1, status: 'ready' });
        set(`class_rooms/${rid}/prep/main/assets/meta`, { pages: 1 });
        set(`class_rooms/${rid}/prep/main/drafts/qabcdefabcdefab`, { kind: 'ox', question: '?' });
        fb.put(`class/${rid}/prep/aabcdefabcdefab/p1.webp`, 100, 'image/webp');
    }
    const P = createPurge({ fb, redis, now });
    assert.strictEqual(await P.purgeRoom(RID, now() + 60000), true);
    assert.deepStrictEqual(under(fb, `class_rooms/${RID}/`), []);
    assert.deepStrictEqual(await listAll(fb, `class/${RID}/`), []);
    assert.strictEqual(under(fb, `class_rooms/${RID2}/prep/`).length, 4, '다른 반 준비함은 그대로');
    assert.deepStrictEqual(await listAll(fb, `class/${RID2}/`), [`class/${RID2}/prep/aabcdefabcdefab/p1.webp`]);
});

test('R3-3: 준비함에 질문이나 문서만 올리고 순서에 넣지 않아 prep/main 문서가 없어도 반 정리가 모두 지운다', async () => {
    const { fb, redis, now } = setup();
    fb.docs.set(`class_rooms/${RID}/prep/main/drafts/qabcdefabcdefab`, { kind: 'ox', question: '?' });
    fb.docs.set(`class_rooms/${RID}/prep/main/assets/aabcdefabcdefab`, { name: '자료', pages: 1, status: 'uploading' });
    fb.docs.set(`class_rooms/${RID}/prep/main/assets/meta`, { pages: 1 });
    assert.strictEqual(await createPurge({ fb, redis, now }).purgeRoom(RID, now() + 60000), true);
    assert.deepStrictEqual(under(fb, `class_rooms/${RID}/`), []);
});
