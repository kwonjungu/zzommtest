'use strict';
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { createFakeFb } = require('./fakes/fake-fb');
const { createFakeRedis } = require('./fakes/fake-redis');
const { createFakeAuth } = require('./fakes/fake-auth');
const { createPurge, schoolYearStart, stageKey, roomKeysKey } = require('../lib/purge');
const { K } = require('../lib/shared/redis');
const server = require('../server');
const { withTeacherLock, CONSENT_VER } = require('../lib/rooms');
const { createRouter: createLessonsRouter } = require('../lib/lessons');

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

test('지난 학년도 반의 수업 501건을 모두 대기열에 넣고 예산 초과 뒤 다음 실행에서 이어서 지운다', async () => {
    const t = Date.UTC(2027, 2, 2, 3);
    const { fb, redis, now, tick } = setup({ t });
    const lessonIds = Array.from({ length: 501 }, (_, i) => `l${i.toString(36).padStart(12, '0')}`);
    for (const lid of lessonIds) fb.docs.set(`class_lessons/${lid}`, { rid: RID, status: 'ended', closeAt: t - 2 * DAY });
    const originalQuery = fb.query.bind(fb);
    let relatedQueryLimit;
    fb.query = async (coll, options) => {
        const result = await originalQuery(coll, options);
        if (coll === 'class_lessons' && options?.where?.some(([field]) => field === 'rid')) {
            relatedQueryLimit = options.limit;
            tick(1000); // 조회가 예산을 넘겨도 먼저 가져온 식별자를 보존해야 한다.
        }
        return result;
    };
    const P = createPurge({ fb, redis, now });
    const first = await P.run({ budgetMs: 10 });
    const queued = await redis.hgetall(K.purge);
    assert.strictEqual(relatedQueryLimit, undefined, 'rid 조회에는 500건 상한을 두지 않는다');
    assert.strictEqual(Object.keys(queued || {}).length, 504, '기존 만료 수업 2건, 추가 수업 501건과 반을 모두 먼저 큐에 기록한다');
    for (const lid of lessonIds) assert.ok(queued[lid], `대기열에서 누락된 수업 ${lid}`);
    assert.strictEqual(first.timedOut, true);
    assert.strictEqual(first.left, 504);

    fb.query = originalQuery;
    const second = await P.run({ budgetMs: 60000 });
    assert.strictEqual(second.timedOut, false);
    assert.strictEqual(second.left, 0);
    for (const lid of lessonIds) assert.strictEqual(fb.docs.has(`class_lessons/${lid}`), false, `남은 수업 ${lid}`);
    assert.strictEqual(fb.docs.has(`class_rooms/${RID}`), false);
});

test('class_ 밖 경로는 지우기를 거절한다', async () => {
    const { fb, redis, now } = setup();
    const P = createPurge({ fb, redis, now });
    await assert.rejects(() => P.purgeLesson('../zzoom_meetings/x', now() + 1000), /class_ 밖/);
    await assert.rejects(() => P.purgeRoom('mabcdefabcdef', now() + 1000), /class_ 밖/);
    assert.strictEqual(fb.docs.has('zzoom_meetings/mabcdefabcdef'), true);
});

test('1년 지난 교사의 class_ 자료는 정리하되 공유 Firebase Auth 계정은 삭제하지 않는다', async () => {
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
    assert.deepStrictEqual(fb.calls.authDeleted || [], [], '공유 Firebase Auth 계정은 삭제하지 않는다');
    assert.strictEqual(await redis.get(K.code('abc')), null, '학생 코드 색인 지움');
    assert.deepStrictEqual(under(fb, `class_rooms/${R_OLD}`), [], '반과 하위 모음은 같은 실행의 대기열 처리가 지움');
});

test('idle 후보 조회 뒤 UID 잠금 안에서 lastLoginAt이 갱신된 교사는 삭제하지 않는다', async () => {
    const { fb, redis, now } = setup();
    const oldAt = now() - 400 * DAY;
    const uid = 'uidbecameactive';
    await fb.set(`class_teachers/${uid}`, { name: '테스트 계정', consentVer: require('../lib/auth').CONSENT_VER, lastLoginAt: oldAt });
    const originalQuery = fb.query.bind(fb);
    let didInterleave = false;
    fb.query = async (coll, options) => {
        const result = await originalQuery(coll, options);
        if (!didInterleave && coll === 'class_teachers') {
            didInterleave = true;
            await withTeacherLock(redis, uid, async lease => {
                await lease.assertOwned();
                await fb.update(`class_teachers/${uid}`, { lastLoginAt: now() });
            });
        }
        return result;
    };
    const out = await createPurge({ fb, redis, now }).run({ budgetMs: 60000 });
    assert.strictEqual(out.teachersRemoved, 0);
    assert.strictEqual(out.teachersSkipped, 1);
    assert.strictEqual(fb.docs.has(`class_teachers/${uid}`), true);
    assert.strictEqual(fb.docs.get(`class_teachers/${uid}`).lastLoginAt, now());
});

test('idle purge가 UID 잠금 사용 중인 교사를 건너뛰고 다른 정리 작업은 계속한다', async () => {
    const { fb, redis, now } = setup();
    const uid = 'uidbusyteacher';
    await fb.set(`class_teachers/${uid}`, { name: '잠금 계정', lastLoginAt: now() - 400 * DAY });
    let entered;
    const acquired = new Promise(resolve => { entered = resolve; });
    let release;
    const barrier = new Promise(resolve => { release = resolve; });
    const lockPromise = withTeacherLock(redis, uid, async () => { entered(); await barrier; });
    await acquired;
    try {
        const out = await createPurge({ fb, redis, now }).run({ budgetMs: 60000 });
        assert.strictEqual(out.teachersRemoved, 0);
        assert.strictEqual(out.teachersSkipped, 1);
        assert.strictEqual(fb.docs.has(`class_teachers/${uid}`), true);
        assert.deepStrictEqual(under(fb, `class_lessons/${LID}`), [], '교사 잠금 경합과 무관한 만료 수업 정리는 계속한다');
        assert.strictEqual(out.left, 0);
    } finally {
        release();
        await lockPromise;
    }
});

test('단회 legacy migration은 class:* 커서를 여러 run에 걸쳐 재개하고 오래된 키를 올바른 room·lesson 인덱스에 등록한다', async () => {
    const { fb, redis, now } = setup();
    const rid2 = 'rbbbbbbbbbbbb', lid2 = 'lcccccccccccc';
    fb.docs.set(`class_rooms/${rid2}`, { name: '다른 반', owner: 'u2', seats: 1, createdAt: now() });
    fb.docs.set(`class_lessons/${lid2}`, { rid: rid2, status: 'ended', closeAt: now() - DAY });

    const quiz = `class:quiz:${RID}:q1:run:key`;
    const quizgen = `class:quizgen:${RID}:cachehash`;
    const poll = `class:poll:${LID_NEW}:poll1`;
    const pollCount = `class:pollcount:${LID_NEW}`;
    const pass = 'class:pt:legacy-pass-target';
    const siblingPass = 'class:pt:legacy-pass-sibling';
    const siblingQuiz = `class:quiz:${rid2}:q2:run:key`;
    const siblingQuizgen = `class:quizgen:${rid2}:othercache`;
    const siblingPoll = `class:poll:${lid2}:poll2`;
    const orphanQuiz = 'class:quiz:rorphanorphan:q:run:key';
    const orphanPoll = 'class:poll:lorphanorphan:poll';
    const orphanPass = 'class:pt:legacy-pass-orphan';
    const nonClass = 'zz:legacy:keep';
    const zzoomKey = 'zzoom:legacy:keep';
    await redis.set(quiz, 'quiz');
    await redis.set(quizgen, 'quizgen');
    await redis.set(poll, 'poll');
    await redis.set(pollCount, 3);
    await redis.set(pass, JSON.stringify({ rid: RID, no: 1, sid: S1 }));
    await redis.set(siblingPass, JSON.stringify({ rid: rid2, no: 1, sid: S2 }));
    await redis.set(siblingQuiz, 'sibling quiz');
    await redis.set(siblingQuizgen, 'sibling quizgen');
    await redis.set(siblingPoll, 'sibling poll');
    await redis.set(orphanQuiz, 'orphan quiz');
    await redis.set(orphanPoll, 'orphan poll');
    await redis.set(orphanPass, JSON.stringify({ rid: 'rmissingxxxxx', no: 1 }));
    await redis.set(nonClass, 'keep');
    await redis.set(zzoomKey, 'zzoom keep');
    const fillers = Array.from({ length: 260 }, (_, i) => `class:unindexed-legacy:${String(i).padStart(4, '0')}`);
    for (const key of fillers) await redis.set(key, 'legacy filler');

    const P = createPurge({ fb, redis, now });
    let runs = 0, out;
    do {
        const scanCount = redis.calls.scans.length;
        out = await P.run({ budgetMs: 60000 });
        runs++;
        assert.strictEqual(redis.calls.scans.length - scanCount, 1, '한 run은 전역 SCAN 페이지를 최대 하나만 읽는다');
        assert.strictEqual(redis.calls.scans.at(-1).match, 'class:*', 'class: 이외 키 공간을 스캔하지 않는다');
        if (out.migrationPending) {
            assert.strictEqual(out.done, 0, 'migration 미완료 상태에서는 destructive purge를 시작하지 않는다');
            assert.ok(fb.docs.has(`class_lessons/${LID}`), 'migration 중에는 만료 수업도 지우지 않는다');
        }
    } while (out.migrationPending && runs < 20);

    assert.ok(runs > 2, '여러 cursor 페이지에 걸쳐 이어져야 한다');
    assert.strictEqual(String(await redis.get(K.purgeRedisMigration)), '1');
    assert.strictEqual(await redis.get(K.purgeRedisMigrationState), null);
    const roomIndex = await redis.hgetall(K.roomKeys(RID));
    const lessonIndex = await redis.hgetall(K.lessonKeys(LID_NEW));
    const otherRoomIndex = await redis.hgetall(K.roomKeys(rid2));
    const otherLessonIndex = await redis.hgetall(K.lessonKeys(lid2));
    for (const key of [quiz, quizgen, poll, pollCount, pass]) assert.strictEqual(roomIndex[key], '1', `room index 누락 ${key}`);
    for (const key of [poll, pollCount]) assert.strictEqual(lessonIndex[key], '1', `lesson index 누락 ${key}`);
    for (const key of [siblingQuiz, siblingQuizgen, siblingPoll, siblingPass]) assert.strictEqual(otherRoomIndex[key], '1', `다른 반 index 누락 ${key}`);
    assert.strictEqual(otherLessonIndex[siblingPoll], '1');
    assert.strictEqual(roomIndex[siblingQuiz], undefined, '다른 반 키를 잘못 등록하지 않는다');
    for (const key of [orphanQuiz, orphanPoll, orphanPass]) assert.strictEqual(await redis.get(key), null, `orphan key 삭제 누락 ${key}`);
    assert.strictEqual(await redis.get(nonClass), 'keep');
    assert.strictEqual(await redis.get(zzoomKey), 'zzoom keep');
    for (const key of fillers) assert.strictEqual(await redis.get(key), 'legacy filler', '인식하지 않는 class 키는 건드리지 않는다');

    const scansAfterMigration = redis.calls.scans.length;
    await P.run({ budgetMs: 60000 });
    assert.strictEqual(redis.calls.scans.length, scansAfterMigration, '완료된 migration은 다시 전체 스캔하지 않는다');
});

test('lesson/room purge는 등록 인덱스만 지우고 개별 Redis SCAN을 하지 않는다', async () => {
    const { fb, redis, now } = setup();
    await redis.set(K.purgeRedisMigration, '1');
    const roomOnly = `class:quiz:${RID}:q1:run:key`;
    const lessonOnly = `class:poll:${LID}:p1`;
    await redis.set(roomOnly, 'quiz');
    await redis.set(lessonOnly, 'poll');
    await redis.hset(K.roomKeys(RID), { [roomOnly]: '1' });
    await redis.hset(K.lessonKeys(LID), { [lessonOnly]: '1' });

    const P = createPurge({ fb, redis, now });
    assert.strictEqual(await P.purgeLesson(LID, now() + 60000), true);
    assert.strictEqual(await redis.get(lessonOnly), null);
    assert.strictEqual(await redis.hgetall(K.lessonKeys(LID)), null, 'lesson 인덱스 키 삭제');
    assert.strictEqual(await P.purgeRoom(RID, now() + 60000), true);
    assert.strictEqual(await redis.get(roomOnly), null);
    assert.strictEqual(await redis.hgetall(K.roomKeys(RID)), null, 'room 인덱스 키 삭제');
    assert.strictEqual(redis.calls.scans.length, 0, '객체별 purge는 Redis 전체 SCAN을 하지 않는다');
});

test('많은 lesson purge 대기열도 migration 완료 뒤 per-object SCAN을 늘리지 않는다', async () => {
    const t = Date.UTC(2027, 2, 2, 3);
    const { fb, redis, now } = setup({ t });
    await redis.set(K.purgeRedisMigration, '1');
    const ids = Array.from({ length: 80 }, (_, i) => `l${(i + 1000).toString(36).padStart(12, '0')}`);
    for (const lid of ids) fb.docs.set(`class_lessons/${lid}`, { rid: RID, status: 'ended', closeAt: t - 40 * DAY });
    const P = createPurge({ fb, redis, now });
    const out = await P.run({ budgetMs: 60000 });
    assert.strictEqual(out.left, 0);
    assert.strictEqual(out.done, ids.length + 3, '기존 만료 수업 두 건과 지난 학년도 반도 함께 정리됨');
    assert.strictEqual(redis.calls.scans.length, 0);
});

test('자동 반 purge가 UID 잠금을 먼저 얻으면 lesson open은 거절되고 orphan lesson/access가 남지 않는다', async () => {
    const t = Date.UTC(2027, 2, 2, 3);
    const { fb, redis, now } = setup({ t });
    for (const path of [...fb.docs.keys()]) if (path.startsWith('class_lessons/')) fb.docs.delete(path);
    await fb.set('class_teachers/u1', { name: '테스트 교사', consentVer: CONSENT_VER, lastLoginAt: now() });
    await redis.set(K.purgeRedisMigration, '1');
    await redis.hset(K.purge, { [RID]: now() });
    const lessonsBefore = [...fb.docs.keys()].filter(path => /^class_lessons\/[^/]+$/.test(path)).sort();
    const app = express();
    app.use('/api', createLessonsRouter({ fb, redis, auth: createFakeAuth({ fb }), now }));
    const srv = app.listen(0);
    let entered, release;
    const atDemotion = new Promise(resolve => { entered = resolve; });
    const holdDemotion = new Promise(resolve => { release = resolve; });
    fb.hooks.beforeWrite = async (op, paths) => {
        if (op === 'tx' && paths.includes(`class_rooms/${RID}`) && paths.includes(`class_rooms/${RID}/access/now`)) {
            fb.hooks.beforeWrite = null;
            entered();
            await holdDemotion;
        }
    };
    try {
        const purge = createPurge({ fb, redis, now });
        const purging = purge.run({ budgetMs: 60000 });
        await atDemotion;
        const opening = fetch(`http://127.0.0.1:${srv.address().port}/api/rooms/${RID}/lessons`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Test-Teacher': 'u1' }, body: '{}' });
        await new Promise(resolve => setTimeout(resolve, 30));
        release();
        const purgeResult = await purging;
        assert.strictEqual(purgeResult.done, 1);
        const openResponse = await opening;
        assert.notStrictEqual(openResponse.status, 201);
        assert.strictEqual(fb.docs.has(`class_rooms/${RID}`), false);
        assert.strictEqual(fb.docs.has(`class_rooms/${RID}/access/now`), false);
        assert.deepStrictEqual([...fb.docs.keys()].filter(path => /^class_lessons\/[^/]+$/.test(path)).sort(), lessonsBefore,
            '잠금 이후 시작한 open이 새 top-level 수업을 만들지 않아야 함');
        const queued = await redis.hgetall(K.purge);
        assert.strictEqual(queued, null, '삭제 대상 top-level 수업이나 orphan queue가 남지 않아야 함');
        assert.strictEqual((await redis.hgetall(K.purge))?.[RID], undefined);
    } finally {
        release?.();
        srv.close();
    }
});

test('school-year purge가 lesson open 뒤 잠금을 얻으면 새 수업을 큐잉하고 함께 정리한다', async () => {
    const t = Date.UTC(2027, 2, 2, 3);
    const { fb, redis, now } = setup({ t });
    await fb.set('class_teachers/u1', { name: '테스트 교사', consentVer: CONSENT_VER, lastLoginAt: now() });
    await redis.set(K.purgeRedisMigration, '1');
    await redis.hset(K.purge, { [RID]: now() });
    const app = express();
    app.use('/api', createLessonsRouter({ fb, redis, auth: createFakeAuth({ fb }), now }));
    const srv = app.listen(0);
    let entered, release;
    const atLessonWrite = new Promise(resolve => { entered = resolve; });
    const holdLessonWrite = new Promise(resolve => { release = resolve; });
    fb.hooks.beforeWrite = async (op, paths) => {
        if (op === 'tx' && paths.some(path => path.startsWith('class_lessons/'))) {
            fb.hooks.beforeWrite = null;
            entered();
            await holdLessonWrite;
        }
    };
    try {
        const opening = fetch(`http://127.0.0.1:${srv.address().port}/api/rooms/${RID}/lessons`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Test-Teacher': 'u1' }, body: '{}' });
        await atLessonWrite;
        const purge = createPurge({ fb, redis, now });
        const busyRun = await purge.run({ budgetMs: 60000 });
        assert.strictEqual(busyRun.roomsSkipped, 1, '잠금 사용 중에는 해당 반만 건너뛴다');
        assert.strictEqual((await redis.hgetall(K.purge))?.[RID] !== undefined, true, 'room queue는 유지한다');
        release();
        const openResponse = await opening;
        assert.strictEqual(openResponse.status, 201);
        const opened = await openResponse.json();

        const resumed = await purge.run({ budgetMs: 60000 });
        assert.strictEqual(resumed.timedOut, false, '다음 cron 실행이 정리를 이어가야 함');
        assert.strictEqual(fb.docs.has(`class_rooms/${RID}`), false);
        assert.strictEqual(fb.docs.has(`class_rooms/${RID}/access/now`), false);
        assert.strictEqual(fb.docs.has(`class_lessons/${opened.lid}`), false, '자동 반 정리 과정에서 해당 수업도 정리되어야 함');
        assert.strictEqual(await redis.hgetall(K.purge), null, '정리 완료 뒤 room/lesson queue를 비워야 함');
    } finally {
        release?.();
        srv.close();
    }
});

test('room purge가 삭제 전이 직후 예산을 넘겨도 ownerless 상태와 대기열을 남겨 다음 실행에서 안전하게 재개한다', async () => {
    const { fb, redis, now, tick } = setup();
    await redis.set(K.purgeRedisMigration, '1');
    const before = fb.docs.get(`class_rooms/${RID}/access/now`);
    fb.hooks.beforeWrite = async (op, paths) => {
        if (op === 'tx' && paths.includes(`class_rooms/${RID}`) && paths.includes(`class_rooms/${RID}/access/now`)) {
            fb.hooks.beforeWrite = null;
            tick(100);
        }
    };
    const purge = createPurge({ fb, redis, now });
    assert.strictEqual(await purge.purgeRoom(RID, now() + 50), false, '전이 뒤 시간 초과면 하위 정리를 중단');
    const room = fb.docs.get(`class_rooms/${RID}`);
    const access = fb.docs.get(`class_rooms/${RID}/access/now`);
    assert.strictEqual(room.owner, '');
    assert.strictEqual(room.status, 'deleting');
    assert.strictEqual(access.liveLid, '');
    assert.strictEqual(access.seats['1'].ver, before.seats['1'].ver + 1);
    assert.ok((await redis.hgetall(K.purge))?.[RID] !== undefined, 'room queue는 재개를 위해 유지');

    assert.strictEqual(await purge.purgeRoom(RID, now() + 60000), true);
    assert.strictEqual(fb.docs.has(`class_rooms/${RID}`), false);
    assert.strictEqual(fb.docs.has(`class_rooms/${RID}/access/now`), false);
    for (const lid of [LID, LID_NEW]) assert.strictEqual(await purge.purgeLesson(lid, now() + 60000), true);
    assert.strictEqual(await redis.hgetall(K.purge), null);
});

test('room purge의 busy 반은 큐에 남기고 같은 cron에서 다른 반 정리는 계속한다', async () => {
    const t = Date.UTC(2027, 2, 2, 3);
    const { fb, redis, now } = setup({ t });
    fb.docs.set(`class_rooms/${RID2}`, { name: '다른 지난 반', owner: 'u2', seats: 1, createdAt: t - 400 * DAY });
    fb.docs.set(`class_rooms/${RID2}/access/now`, { liveLid: '', seats: {} });
    await redis.set(K.purgeRedisMigration, '1');
    await redis.hset(K.purge, { [RID]: now(), [RID2]: now() });

    let entered, release;
    const acquired = new Promise(resolve => { entered = resolve; });
    const held = withTeacherLock(redis, 'u1', async () => {
        entered();
        await new Promise(resolve => { release = resolve; });
    });
    await acquired;
    try {
        const out = await createPurge({ fb, redis, now }).run({ budgetMs: 60000 });
        assert.strictEqual(out.roomsSkipped, 1);
        assert.strictEqual(out.timedOut, false);
        assert.strictEqual(fb.docs.has(`class_rooms/${RID}`), true, 'busy 반은 현재 실행에서 보존');
        assert.ok(fb.docs.has(`class_rooms/${RID2}`) === false, 'busy 반 뒤 다른 반 정리는 계속');
        const queue = await redis.hgetall(K.purge);
        assert.ok(queue && queue[RID] !== undefined, 'busy 반은 다음 cron을 위해 queue에 남음');
        assert.strictEqual(queue[RID2], undefined, '완료된 반은 queue에서 제거');
    } finally {
        release?.();
        await held;
    }
});

test('기존 class:authretry 대기자료는 Auth를 건드리지 않고 안전하게 폐기한다', async () => {
    const { fb, redis, now } = setup();
    const { AUTH_RETRY_KEY } = require('../lib/rooms');
    const ACTIVE = 'uidactive0001', UNLINKED = 'uidold0002';
    await fb.set(`class_teachers/${ACTIVE}`, { name: '활성 교사', consentVer: 1, lastLoginAt: now() });
    await redis.hset(AUTH_RETRY_KEY, { [ACTIVE]: now(), [UNLINKED]: now() });
    fb.deleteAuthUser = async () => { throw new Error('공유 Auth 삭제가 호출되면 안 됩니다'); };
    const out = await createPurge({ fb, redis, now }).run({ budgetMs: 60000 });
    assert.strictEqual(out.authRetryDiscarded, 2);
    assert.deepStrictEqual(fb.calls.authDeleted || [], []);
    assert.strictEqual(fb.docs.has(`class_teachers/${ACTIVE}`), true, '활성 교사 기록 보존');
    assert.deepStrictEqual(Object.keys((await redis.hgetall(AUTH_RETRY_KEY)) || {}), []);
});

test('보호된 purge 관리 경로는 phase 0~4에서 열리고 CRON_SECRET 없는 공개 호출은 401', async () => {
    const oldPhase = process.env.CLASS_PHASE;
    try {
        for (const phase of [0, 1, 2, 3, 4]) {
            process.env.CLASS_PHASE = String(phase);
            const { fb, redis } = setup();
            const app = express();
            app.get('/api/maintenance/purge', server.createPurgeHandler({
                getDeps: () => ({ fb, redis }), env: { CRON_SECRET: 'test-cron-secret' }
            }));
            app.use('/api', server.phaseGate);
            const srv = app.listen(0);
            try {
                const url = `http://127.0.0.1:${srv.address().port}/api/maintenance/purge`;
                const publicCall = await fetch(url);
                assert.strictEqual(publicCall.status, 401, `phase ${phase} 공개 호출`);
                const wrongSecret = await fetch(url, { headers: { Authorization: 'Bearer wrong' } });
                assert.strictEqual(wrongSecret.status, 401, `phase ${phase} 잘못된 secret`);
                const cronCall = await fetch(url, { headers: { Authorization: 'Bearer test-cron-secret' } });
                assert.strictEqual(cronCall.status, 200, `phase ${phase} cron 호출`);
            } finally { srv.close(); }
        }
    } finally {
        if (oldPhase === undefined) delete process.env.CLASS_PHASE;
        else process.env.CLASS_PHASE = oldPhase;
    }
});

test('phase 4는 실제 라우터가 없는 공지·채팅 URL을 허용하지 않는다', async () => {
    const oldPhase = process.env.CLASS_PHASE;
    process.env.CLASS_PHASE = '4';
    const app = express();
    app.use('/api', server.phaseGate);
    app.post('/api/rooms/rabcdefghijkl/notices', (req, res) => res.json({ ok: true }));
    const srv = app.listen(0);
    try {
        const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/rooms/rabcdefghijkl/notices`, { method: 'POST' });
        assert.strictEqual(r.status, 423);
        assert.strictEqual((await r.json()).error, 'phase_locked');
    } finally {
        srv.close();
        if (oldPhase === undefined) delete process.env.CLASS_PHASE;
        else process.env.CLASS_PHASE = oldPhase;
    }
});
