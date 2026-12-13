'use strict';
// 쭘 수업 정리 작업(설계서 9장 7항, 어드바이저 D-01-6). 지우기는 모두 되풀이해도 안전하다.
// - 수업(class_lessons/{lid}): 닫힌 뒤 30일(closeAt 기준. 자동 닫기 시각이 곧 늦어도 닫히는 시각)
// - 반(class_rooms/{rid}): 학년도 끝(2월 말). 지금 학년도(3월 1일 시작, 한국 시각)보다 앞서 만든 반
// - Firestore 는 부모를 지워도 하위 모음이 남으므로 알려진 경로를 모두 돈다. mine/{sid}, dm/{sid} 처럼 두 단계 아래는 sid 를 모아 돈다.
// - 멈추면 Redis class:purge:stage:<id> 에 "단계|위치" 를 남겨 다음 실행이 이어 한다. 대기열은 class:purge 해시(id → 넣은 시각).
// - class_ 모음과 class: 키만 지운다. zzoom_ 과 쭘 키는 건드리지 않는다.
const { K } = require('./shared/redis');

const DAY = 86400000;
const LESSON_KEEP = 30 * DAY;
const STAGE_TTL = 30 * 86400;
const MIGRATION_SCAN_COUNT = 100;
const stageKey = id => K.purgeStage(id);
const roomKeysKey = rid => K.roomKeys(rid);
const lessonKeysKey = lid => K.lessonKeys(lid);

const LESSON_SUBS = ['people', 'strokes', 'shown', 'chat', 'polls', 'hands', 'pages', 'quiz'];
const LESSON_STAGES = ['mine', 'subs', 'redis', 'doc'];
// 반 아래 경로 나무: 이름 → 그 문서들 아래의 하위 모음 나무
const ROOM_TREE = {
    access: {}, seats: {},
    notices: { reads: {} },
    tasks: { subs: {} },
    quizzes: { runs: { students: {} } }
};
const ROOM_STAGES = ['dm', 'tree', 'redis', 'doc'];
async function redisScan(redis, cursor, match, count = 100) {
    const result = await redis.scan(String(cursor || '0'), { match, count });
    if (Array.isArray(result)) return { cursor: String(result[0] ?? '0'), keys: Array.isArray(result[1]) ? result[1].map(String) : [] };
    return { cursor: String(result?.cursor ?? '0'), keys: Array.isArray(result?.keys) ? result.keys.map(String) : [] };
}

const scopedFb = (fb, deadline) => (typeof fb.scoped === 'function' ? fb.scoped(deadline) : fb);
const assertClass = p => { if (!/^class_(rooms|lessons)\/[a-z0-9]+(\/[A-Za-z0-9_-]+)*$/.test(p)) throw new Error('class_ 밖 경로를 지우려 함: ' + p); };
const LID_RE = /^l[a-z0-9]{12}$/, RID_RE = /^r[a-z0-9]{12}$/;

// 지금 학년도 시작(3월 1일 0시, 한국 시각)의 UTC ms
function schoolYearStart(ms) {
    const k = new Date(ms + 9 * 3600000);
    const y = k.getUTCMonth() >= 2 ? k.getUTCFullYear() : k.getUTCFullYear() - 1;
    return Date.UTC(y, 2, 1) - 9 * 3600000;
}

const TEACHER_IDLE = 365 * 24 * 3600000;   // 교사 1년 안 쓰면 지움(설계서 5-1 동의 화면)

function createPurge({ fb: rawFb, redis, now = Date.now }) {
    // 모음 하나를 비운다(그 문서들만, 하위 모음은 따로). 다 비웠으면 true
    async function removeCollection(fb, coll, deadline, lease = null) {
        assertClass(coll);
        for (;;) {
            if (now() > deadline) return false;
            const { docs } = await fb.list(coll, { pageSize: 500 });
            if (!docs.length) return true;
            await lease?.assertOwned();
            await fb.batch(docs.map(d => ({ op: 'delete', path: `${coll}/${d.id}` })));
        }
    }
    // 나무를 따라 아래부터 지운다(부모 문서를 먼저 지우면 하위 모음을 찾을 문서 id 를 잃는다)
    async function removeTree(fb, coll, tree, deadline, lease = null) {
        assertClass(coll);
        const subNames = Object.keys(tree);
        if (subNames.length) {
            let token;
            do {
                if (now() > deadline) return false;
                await lease?.assertOwned();
                const { docs, next } = await fb.list(coll, { pageSize: 300, pageToken: token });
                for (const d of docs) for (const s of subNames) if (!(await removeTree(fb, `${coll}/${d.id}/${s}`, tree[s], deadline, lease))) return false;
                token = next;
            } while (token);
        }
        return removeCollection(fb, coll, deadline, lease);
    }
    async function readStage(id, stages) {
        const raw = await redis.get(stageKey(id));
        const [s, pos] = String(raw || '').split('|');
        const i = stages.indexOf(s);
        return { i: i < 0 ? 0 : i, pos: pos || '' };
    }
    const saveStage = (id, s, pos = '') => redis.set(stageKey(id), `${s}|${pos}`, { ex: STAGE_TTL });

    function parseMigrationState(value) {
        if (!value) return { cursor: '0', keys: null, nextCursor: '0', index: 0 };
        try {
            const state = typeof value === 'string' ? JSON.parse(value) : value;
            if (!state || typeof state !== 'object' || !Array.isArray(state.keys)) return { cursor: String(state?.cursor || '0'), keys: null, nextCursor: '0', index: 0 };
            return { cursor: String(state.cursor || '0'), keys: state.keys.map(String), nextCursor: String(state.nextCursor || '0'), index: Math.max(0, Number(state.index) || 0) };
        } catch { return { cursor: '0', keys: null, nextCursor: '0', index: 0 }; }
    }

    async function migrateLegacyKey(key, roomCache, lessonCache) {
        if (typeof key !== 'string' || !key.startsWith('class:')) return;
        const quiz = /^class:quiz:(r[a-z0-9]{12}):.+$/.exec(key);
        const quizgen = /^class:quizgen:(r[a-z0-9]{12}):.+$/.exec(key);
        const poll = /^class:poll:(l[a-z0-9]{12}):.+$/.exec(key);
        const pollCount = /^class:pollcount:(l[a-z0-9]{12})$/.exec(key);
        const pass = /^class:pt:[A-Za-z0-9_-]+$/.test(key);

        if (quiz || quizgen) {
            const rid = (quiz || quizgen)[1];
            if (!roomCache.has(rid)) roomCache.set(rid, await rawFb.get(`class_rooms/${rid}`));
            if (!roomCache.get(rid)) { await redis.del(key); return; }
            await redis.hset(roomKeysKey(rid), { [key]: '1' });
            return;
        }
        if (poll || pollCount) {
            const lid = (poll || pollCount)[1];
            if (!lessonCache.has(lid)) lessonCache.set(lid, await rawFb.get(`class_lessons/${lid}`));
            const lesson = lessonCache.get(lid);
            const rid = lesson?.rid;
            if (!lesson || !RID_RE.test(String(rid || ''))) { await redis.del(key); return; }
            if (!roomCache.has(rid)) roomCache.set(rid, await rawFb.get(`class_rooms/${rid}`));
            if (!roomCache.get(rid)) { await redis.del(key); return; }
            await redis.hset(roomKeysKey(rid), { [key]: '1' });
            await redis.hset(lessonKeysKey(lid), { [key]: '1' });
            return;
        }
        if (pass) {
            const raw = await redis.get(key);
            let value;
            try { value = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { value = null; }
            const rid = value?.rid;
            if (!RID_RE.test(String(rid || ''))) { await redis.del(key); return; }
            if (!roomCache.has(rid)) roomCache.set(rid, await rawFb.get(`class_rooms/${rid}`));
            if (!roomCache.get(rid)) { await redis.del(key); return; }
            await redis.hset(roomKeysKey(rid), { [key]: '1' });
        }
    }

    // 레거시 키는 배포 후 한 번만 class:* 커서 페이지로 색인한다. 한 run은 최대 한 페이지를 읽고,
    // 페이지 처리 또는 다음 커서가 남으면 destructive purge 전에 반환해 중단 후에도 정확히 이어간다.
    async function migrateLegacyRedisKeys(deadline) {
        if (await redis.get(K.purgeRedisMigration)) return true;
        let state = parseMigrationState(await redis.get(K.purgeRedisMigrationState));
        if (!state.keys) {
            if (now() > deadline) return false;
            await redis.set(K.purgeRedisMigrationState, JSON.stringify(state));
            const page = await redisScan(redis, state.cursor, 'class:*', MIGRATION_SCAN_COUNT);
            state = { cursor: state.cursor, keys: page.keys, nextCursor: page.cursor, index: 0 };
            await redis.set(K.purgeRedisMigrationState, JSON.stringify(state));
        }
        const roomCache = new Map(), lessonCache = new Map();
        for (let i = state.index; i < state.keys.length; i++) {
            if (now() > deadline) {
                state.index = i;
                await redis.set(K.purgeRedisMigrationState, JSON.stringify(state));
                return false;
            }
            await migrateLegacyKey(state.keys[i], roomCache, lessonCache);
            state.index = i + 1;
            await redis.set(K.purgeRedisMigrationState, JSON.stringify(state));
        }
        if (state.nextCursor === '0') {
            await redis.set(K.purgeRedisMigration, '1');
            await redis.del(K.purgeRedisMigrationState);
            return true;
        }
        await redis.set(K.purgeRedisMigrationState, JSON.stringify({ cursor: state.nextCursor, keys: null, nextCursor: '0', index: 0 }));
        return false;
    }

    // sid 모으기: 부모 문서 목록 + 권한 문서의 지금 sid + 문서에 남긴 sid 목록(sids). 번호를 넘긴 옛 sid 도 놓치지 않으려고 셋을 합친다
    async function collectSids(fb, parentColl, accessPath, extra) {
        const set = new Set(extra || []);
        let token;
        do {
            const { docs, next } = await fb.list(parentColl, { pageSize: 300, pageToken: token });
            docs.forEach(d => set.add(d.id)); token = next;
        } while (token);
        const acc = accessPath ? await fb.get(accessPath) : null;
        for (const v of Object.values(acc?.seats || {})) if (v && v.sid) set.add(v.sid);
        return [...set].filter(s => /^s[a-z0-9]{12}$/.test(s)).sort();
    }

    // 수업 하나를 끝까지(또는 시간 상한까지) 지운다. 다 지웠으면 true
    async function purgeLesson(lid, deadline) {
        if (!LID_RE.test(lid)) throw new Error('class_ 밖 경로를 지우려 함: 수업 id ' + lid);
        const fb = scopedFb(rawFb, deadline);
        const lpath = `class_lessons/${lid}`;
        const L = await fb.get(lpath);
        let { i, pos } = await readStage(lid, LESSON_STAGES);
        for (; i < LESSON_STAGES.length; i++, pos = '') {
            const s = LESSON_STAGES[i];
            await saveStage(lid, s, pos);
            if (s === 'mine') {
                const sids = await collectSids(fb, `${lpath}/mine`, L?.rid ? `class_rooms/${L.rid}/access/now` : null, L?.sids);
                for (const sid of sids) {
                    if (pos && sid < pos) continue;        // 앞서 끝낸 sid 는 건너뜀(이미 지웠어도 다시 해도 안전)
                    await saveStage(lid, s, sid);
                    if (!(await removeCollection(fb, `${lpath}/mine/${sid}/strokes`, deadline))) return false;
                    if (!(await removeCollection(fb, `${lpath}/mine/${sid}/pages`, deadline))) return false;   // 각자 쪽 지우기 세대(감사 F7)
                }
                if (!(await removeCollection(fb, `${lpath}/mine`, deadline))) return false;
            }
            if (s === 'subs') for (const sub of LESSON_SUBS) if (!(await removeCollection(fb, `${lpath}/${sub}`, deadline))) return false;
            if (s === 'redis') {
                // 판서 장부와 예전 실시간 퀴즈 키는 고정 이름, 나머지는 수업 인덱스에서 가져온다.
                const indexed = await redis.hgetall(lessonKeysKey(lid));
                const fixed = [K.strokes(lid, 'count'), K.strokes(lid, 'person'), `class:quiz:live:${lid}`, `class:pollcount:${lid}`];
                const keys = [...new Set([
                    ...Object.keys(indexed || {}).filter(key => String(indexed[key]) === '1' && key.startsWith('class:')),
                    ...fixed
                ])].filter(key => key.startsWith('class:') && key !== lessonKeysKey(lid));
                const offset = Math.max(0, Number(pos) || 0);
                for (let j = offset; j < keys.length; j += 100) {
                    if (now() > deadline) return false;
                    await redis.del(...keys.slice(j, Math.min(keys.length, j + 100)));
                    pos = String(Math.min(keys.length, j + 100));
                    await saveStage(lid, s, pos);
                }
                await redis.del(lessonKeysKey(lid));
            }
            if (s === 'doc') {
                // 앞 단계 사이 늦게 들어온 하위 문서를 한 번 더 훑고 수업 문서를 지운다
                for (const sub of LESSON_SUBS) if (!(await removeCollection(fb, `${lpath}/${sub}`, deadline))) return false;
                await fb.delete(lpath);
            }
            if (now() > deadline && i < LESSON_STAGES.length - 1) return false;
        }
        await redis.hdel(K.purge, lid);
        await redis.del(stageKey(lid));
        return true;
    }

    async function purgeRoomUnlocked(rid, deadline, R, lease = null) {
        if (!RID_RE.test(rid)) throw new Error('class_ 밖 경로를 지우려 함: 반 id ' + rid);
        const fb = scopedFb(rawFb, deadline);
        const rpath = `class_rooms/${rid}`;
        let { i, pos } = await readStage(rid, ROOM_STAGES);
        for (; i < ROOM_STAGES.length; i++, pos = '') {
            await lease?.assertOwned();
            const s = ROOM_STAGES[i];
            await saveStage(rid, s, pos);
            if (s === 'dm') {
                const sids = await collectSids(fb, `${rpath}/dm`, `${rpath}/access/now`, R?.sids);
                for (const sid of sids) {
                    await lease?.assertOwned();
                    if (pos && sid < pos) continue;
                    await saveStage(rid, s, sid);
                    if (!(await removeCollection(fb, `${rpath}/dm/${sid}/msgs`, deadline, lease))) return false;
                }
                if (!(await removeCollection(fb, `${rpath}/dm`, deadline, lease))) return false;
            }
            if (s === 'tree') {
                // access 는 dm 의 sid 모으기에 쓰므로 tree 단계(dm 뒤)에서 지운다
                for (const name of Object.keys(ROOM_TREE)) {
                    await lease?.assertOwned();
                    if (!(await removeTree(fb, `${rpath}/${name}`, ROOM_TREE[name], deadline))) return false;
                }
            }
            if (s === 'redis') {
                const idx = await redis.hgetall(roomKeysKey(rid));
                const keys = Object.keys(idx || {}).filter(k => String(idx[k]) === '1' && k.startsWith('class:'));
                // 이전 등록 체계의 코드 및 차단 키도 함께 지운다.
                const codes = await redis.hgetall(K.roomCodes(rid));
                for (const h of Object.values(codes || {})) keys.push(K.code(String(h)));
                const seats = Math.max(0, Math.min(60, Number(R?.seats) || 30));
                for (let no = 1; no <= seats; no++) keys.push(K.block(rid, no));
                const uniqueKeys = [...new Set(keys)].filter(k => k.startsWith('class:') && k !== roomKeysKey(rid));
                const offset = Math.max(0, Number(pos) || 0);
                for (let j = offset; j < uniqueKeys.length; j += 100) {
                    if (now() > deadline) return false;
                    await lease?.assertOwned();
                    await redis.del(...uniqueKeys.slice(j, Math.min(uniqueKeys.length, j + 100)));
                    pos = String(Math.min(uniqueKeys.length, j + 100));
                    await saveStage(rid, s, pos);
                }
                await redis.del(K.roomCodes(rid), roomKeysKey(rid));
            }
            if (s === 'doc') { await lease?.assertOwned(); await fb.delete(rpath); }
            if (now() > deadline && i < ROOM_STAGES.length - 1) return false;
        }
        await redis.hdel(K.purge, rid);
        await redis.del(stageKey(rid));
        return true;
    }

    async function prepareRoomForDeletion(rid, expectedOwner, deadline, lease) {
        const fb = scopedFb(rawFb, deadline);
        const rpath = `class_rooms/${rid}`;
        if (now() > deadline) return false;
        const current = await fb.get(rpath);
        if (current?.owner && current.owner !== expectedOwner) return null;

        // 수업 열기가 purge 후보 조회보다 뒤에 끝났더라도 먼저 수업 ID를 대기열에 보존한다.
        const lessons = await fb.query('class_lessons', { where: [['rid', '==', rid]] });
        const queued = Object.fromEntries(lessons.map(lesson => [lesson.id, now()]));
        queued[rid] = now();
        await redis.hset(K.purge, queued);
        await lease?.assertOwned();
        if (now() > deadline) return false;

        let ownershipChanged = false;
        await fb.runTransaction(async tx => {
            const room = await tx.get(rpath);
            if (!room) return;
            if (room.owner && room.owner !== expectedOwner) { ownershipChanged = true; return; }
            const access = await tx.get(`${rpath}/access/now`);
            const needsTransition = room.owner !== '' || room.status !== 'deleting';
            const seats = {};
            for (const [no, seat] of Object.entries(access?.seats || {})) {
                seats[no] = { ...seat, ver: Number(seat.ver || 0) + (needsTransition ? 1 : 0) };
            }
            tx.update(rpath, {
                owner: '', status: 'deleting', deletedAt: room.deletedAt || now()
            });
            if (access && (needsTransition || access.liveLid)) {
                tx.update(`${rpath}/access/now`, { liveLid: '', seats });
            }
        });
        if (ownershipChanged) return null;
        await lease?.assertOwned();
        return await fb.get(rpath);
    }

    const ROOM_BUSY = Symbol('room_purge_busy');
    async function purgeRoomForRun(rid, deadline) {
        if (!RID_RE.test(rid)) throw new Error('class_ 밖 경로를 지우려 함: 반 id ' + rid);
        const initial = await rawFb.get(`class_rooms/${rid}`);
        const owner = initial?.owner;
        const finish = async lease => {
            const room = await prepareRoomForDeletion(rid, owner, deadline, lease);
            if (room === null) return ROOM_BUSY;
            if (room === false) return false;
            return purgeRoomUnlocked(rid, deadline, room, lease);
        };
        if (!owner) return finish(null);
        try {
            return await require('./rooms').withTeacherLock(redis, owner, finish, { waitMs: 0 });
        } catch (error) {
            if (error?.code === 'teacher_busy' || error?.code === 'teacher_lock_lost') return ROOM_BUSY;
            throw error;
        }
    }
    async function purgeRoom(rid, deadline) {
        const result = await purgeRoomForRun(rid, deadline);
        return result === ROOM_BUSY ? false : result;
    }

    const enqueue = (id, at = now()) => redis.hset(K.purge, { [id]: at });

    // 한 번 실행(매일 cron): 기한 지난 수업과 반을 대기열에 넣고, 대기열을 시간 상한까지 지운다.
    // 반을 지울 때 그 반의 수업도 함께 대기열에 넣는다(반이 먼저 사라져도 수업은 closeAt 으로도 걸린다).
    async function run({ budgetMs = 50000 } = {}) {
        const start = now(), deadline = start + budgetMs;
        const fb = scopedFb(rawFb, deadline);
        const out = { lessonsQueued: 0, roomsQueued: 0, teachersRemoved: 0, teachersSkipped: 0, roomsSkipped: 0, done: 0, left: 0, timedOut: false };
        if (!(await migrateLegacyRedisKeys(deadline))) {
            out.migrationPending = true;
            out.left = Object.keys((await redis.hgetall(K.purge)) || {}).length;
            return out;
        }
        // 마지막 로그인 뒤 1년 동안 쓰지 않은 교사는 class_ 자료를 대기열에 넣어 정리한다.
        const idle = await fb.query('class_teachers', { where: [['lastLoginAt', '<', start - TEACHER_IDLE]], limit: 50 });
        for (const d of idle) {
            if (now() > deadline) break;
            try {
                const result = await require('./rooms').withdrawTeacher({ fb: rawFb, redis, now }, d.id, { idleBefore: start - TEACHER_IDLE, waitMs: 0 });
                if (result.skipped) out.teachersSkipped++;
                else out.teachersRemoved++;
            } catch (e) {
                if (e?.code === 'teacher_busy') { out.teachersSkipped++; continue; }
                throw e;
            }
        }
        // 과거 배포에서 남은 Auth 삭제 재시도 키만 폐기한다. 공유 Firebase Auth 계정은 조회하거나 삭제하지 않는다.
        const { AUTH_RETRY_KEY } = require('./rooms');
        out.authRetryDiscarded = 0;
        const legacyAuthQueue = Object.keys((await redis.hgetall(AUTH_RETRY_KEY)) || {});
        for (let i = 0; i < legacyAuthQueue.length; i += 100) {
            if (now() > deadline) break;
            out.authRetryDiscarded += Number(await redis.hdel(AUTH_RETRY_KEY, ...legacyAuthQueue.slice(i, i + 100))) || 0;
        }
        const lessons = await fb.query('class_lessons', { where: [['closeAt', '<', start - LESSON_KEEP]], limit: 200 });
        for (const d of lessons) { await enqueue(d.id, start); out.lessonsQueued++; }
        const rooms = await fb.query('class_rooms', { where: [['createdAt', '<', schoolYearStart(start)]], limit: 100 });
        for (const d of rooms) {
            if (now() > deadline) break;
            // runQuery 어댑터는 cursor pagination을 제공하지 않으므로 limit을 두지 않아 하위 수업을 빠짐없이 가져온다.
            // 대기열을 한 번에 먼저 기록해 이후 예산 초과·이어하기에서도 반/수업 ID를 잃지 않는다.
            const ls = await fb.query('class_lessons', { where: [['rid', '==', d.id]] });
            const queue = Object.fromEntries(ls.map(l => [l.id, start]));
            queue[d.id] = start;
            await redis.hset(K.purge, queue);
            out.lessonsQueued += ls.length;
            out.roomsQueued++;
        }
        // 수업(l…)을 반(r…)보다 먼저 지운다: 수업 정리가 반의 권한 문서로 옛 sid 를 모으기 때문
        const q = Object.keys((await redis.hgetall(K.purge)) || {}).sort((a, b) => (a[0] === b[0] ? (a < b ? -1 : 1) : a[0] === 'l' ? -1 : 1));
        for (const id of q) {
            if (now() > deadline) { out.timedOut = true; break; }
            let ok = false;
            if (/^l[a-z0-9]{12}$/.test(id)) ok = await purgeLesson(id, deadline);
            else if (/^r[a-z0-9]{12}$/.test(id)) ok = await purgeRoomForRun(id, deadline);
            else { await redis.hdel(K.purge, id); continue; }   // 모르는 항목은 버린다(쭘 대기열은 다른 키라 섞이지 않음)
            if (ok === ROOM_BUSY) { out.roomsSkipped++; continue; }
            if (ok) out.done++; else { out.timedOut = true; break; }
        }
        out.left = Object.keys((await redis.hgetall(K.purge)) || {}).length;
        return out;
    }

    return { run, purgeLesson, purgeRoom, enqueue, schoolYearStart };
}

module.exports = { createPurge, TEACHER_IDLE, schoolYearStart, LESSON_KEEP, LESSON_SUBS, ROOM_TREE, stageKey, roomKeysKey };
