'use strict';
// 쭘 수업 정리 작업(설계서 9장 7항, 어드바이저 D-01-6). 지우기는 모두 되풀이해도 안전하다.
// - 수업(class_lessons/{lid}): 닫힌 뒤 30일(closeAt 기준. 자동 닫기 시각이 곧 늦어도 닫히는 시각)
// - 반(class_rooms/{rid}): 학년도 끝(2월 말). 지금 학년도(3월 1일 시작, 한국 시각)보다 앞서 만든 반
// - Firestore 는 부모를 지워도 하위 모음이 남으므로 알려진 경로를 모두 돈다. mine/{sid}, dm/{sid} 처럼 두 단계 아래는 sid 를 모아 돈다.
// - 멈추면 Redis class:purge:stage:<id> 에 "단계|위치" 를 남겨 다음 실행이 이어 한다. 대기열은 class:purge 해시(id → 넣은 시각).
// - class_ 모음과 class: 키만 지운다. zzoom_ 과 쭘 키는 건드리지 않는다.
const { K } = require('./shared/redis');
const { safeErr } = require('./shared/util');

const DAY = 86400000;
const LESSON_KEEP = 30 * DAY;
const STAGE_TTL = 30 * 86400;
// 아래 두 키는 lib/shared/redis.js 의 K 로 옮겨야 한다(공통 파일이라 줄 G 가 고치지 않음, P1-G.md 참고)
const stageKey = id => `class:purge:stage:${id}`;
const roomKeysKey = rid => `class:roomkeys:${rid}`;   // 반이 만든 Redis 키 목록(해시: 키 → 1). 코드 색인처럼 이름으로 다시 만들 수 없는 키

// plan, assets, drafts: 초기 앱의 수업 순서, 자료 쪽 목록, 준비한 질문(MVP-CONTRACT, 교사만 읽음)
const LESSON_SUBS = ['people', 'strokes', 'shown', 'chat', 'polls', 'hands', 'pages', 'quiz', 'plan', 'assets', 'drafts'];
// redis 는 subs 앞: 투표 원표 키(class:poll:<lid>:<pid>)를 polls 문서 id 로 다시 만들기 때문에 문서를 지우기 전에 해야 한다(T02 D-T02-6)
// files 는 doc 앞: Storage 경로 class/{rid}/{lid}/ 의 rid 를 수업 문서에서 읽기 때문(문서를 먼저 지우면 반 id 를 잃는다)
const LESSON_STAGES = ['mine', 'redis', 'files', 'subs', 'doc'];
// 반 아래 경로 나무: 이름 → 그 문서들 아래의 하위 모음 나무
const ROOM_TREE = {
    access: {}, seats: {},
    notices: { reads: {} },
    tasks: { subs: {} },
    quizzes: { runs: { students: {} } },
    prep: { assets: {}, drafts: {} }   // 다음 수업 준비함(lib/prep.js): prep/main 과 그 아래 자료 목록, 준비한 질문. 쪽 그림은 files 단계(class/{rid}/prep/)
};
// redis 는 tree 앞: 퀴즈 정답 키와 원표 키(class:quiz:<rid>:<qid>:<runId>:key|q<i>)를 회차 문서로 다시 만들기 때문(T02 D-T02-6)
// files: 반 아래 모든 수업 자료(class/{rid}/). 수업 문서가 먼저 사라졌어도 반 정리에서 한 번 더 비운다
const ROOM_STAGES = ['dm', 'redis', 'files', 'tree', 'doc'];
// 새 모듈의 Redis 키 이름. lib/polls.js, lib/quiz.js 와 반드시 같아야 한다(tests/purge.test.js 가 대조)
const pollKey = (lid, pid) => `class:poll:${lid}:${pid}`;
const pollCountKey = lid => `class:pollcount:${lid}`;
const quizKeyKey = (rid, qid, runId) => `class:quiz:${rid}:${qid}:${runId}:key`;
const quizBallotKey = (rid, qid, runId, i) => `class:quiz:${rid}:${qid}:${runId}:q${i}`;
const QUIZ_MAX_ITEMS = 100;
// 수업이 만든 Redis 키 중 Firestore 문서로 다시 만들 수 없는 것(문서 쓰기 전에 실패한 원표 등)을 모듈이 등록하는 해시(T2-L 원표 틈).
// 등록은 lib/polls.js 가 해야 한다(M1-F 보고서 제안). 비어 있으면 아무것도 안 한다.
const lessonKeysKey = lid => `class:lessonkeys:${lid}`;
const UPLOAD_STUCK = DAY;   // 하루 넘게 uploading 인 자료는 멈춘 업로드로 보고 지운다
const STORAGE_PREFIX_RE = /^class\/r[a-z0-9]{12}\/(l[a-z0-9]{12}\/([A-Za-z0-9_-]+\/)?)?$/;   // 회차 문서에 count 가 없을 때 원표 키를 이만큼 시도해 지운다(없는 키 지우기는 안전)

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

function createPurge({ fb: rawFb, redis, storage = null, now = Date.now }) {
    // Storage 접두사 아래 파일을 모두 지운다. lib/shared/storage.js 의 removePrefix(prefix) 를 주입받고,
    // 없으면 fb.storage 의 list 와 remove 로 한 개씩 지운다. class/ 밖은 절대 지우지 않는다(백암이, 쭘과 같은 버킷)
    async function removeFiles(prefix, deadline) {
        if (!STORAGE_PREFIX_RE.test(prefix)) throw new Error('class/ 밖 Storage 경로를 지우려 함: ' + prefix);
        if (storage && typeof storage.removePrefix === 'function') { await storage.removePrefix(prefix); return true; }
        const st = rawFb.storage;
        if (!st || typeof st.list !== 'function') return true;   // 파일 저장소가 없는 환경(시험 등)
        for (;;) {
            if (now() > deadline) return false;
            const { items } = await st.list(prefix, { max: 500 });
            const mine = (items || []).filter(o => typeof o.name === 'string' && o.name.startsWith(prefix));
            if (!mine.length) return true;
            for (const o of mine) await st.remove(o.name);
        }
    }
    // 모음 하나를 비운다(그 문서들만, 하위 모음은 따로). 다 비웠으면 true
    async function removeCollection(fb, coll, deadline) {
        assertClass(coll);
        for (;;) {
            if (now() > deadline) return false;
            const { docs } = await fb.list(coll, { pageSize: 500 });
            if (!docs.length) return true;
            await fb.batch(docs.map(d => ({ op: 'delete', path: `${coll}/${d.id}` })));
        }
    }
    // 나무를 따라 아래부터 지운다(부모 문서를 먼저 지우면 하위 모음을 찾을 문서 id 를 잃는다)
    async function removeTree(fb, coll, tree, deadline) {
        assertClass(coll);
        const subNames = Object.keys(tree);
        if (subNames.length) {
            let token;
            do {
                if (now() > deadline) return false;
                const { docs, next } = await fb.list(coll, { pageSize: 300, pageToken: token });
                for (const d of docs) for (const s of subNames) if (!(await removeTree(fb, `${coll}/${d.id}/${s}`, tree[s], deadline))) return false;
                token = next;
            } while (token);
        }
        return removeCollection(fb, coll, deadline);
    }
    async function readStage(id, stages) {
        const raw = await redis.get(stageKey(id));
        const [s, pos] = String(raw || '').split('|');
        const i = stages.indexOf(s);
        return { i: i < 0 ? 0 : i, pos: pos || '' };
    }
    const saveStage = (id, s, pos = '') => redis.set(stageKey(id), `${s}|${pos}`, { ex: STAGE_TTL });
    // 모음의 문서 id 목록(쪽 넘김). 질의가 아니라 목록이라 색인이 필요 없다
    async function listIds(fb, coll) {
        assertClass(coll);
        const ids = []; let token;
        do { const { docs, next } = await fb.list(coll, { pageSize: 300, pageToken: token }); docs.forEach(d => ids.push(d.id)); token = next; } while (token);
        return ids;
    }
    // class: 키만 100개씩 지운다(쭘 키는 절대 안 지움)
    async function delKeys(keys) {
        const ks = [...new Set(keys)].filter(k => typeof k === 'string' && k.startsWith('class:'));
        for (let j = 0; j < ks.length; j += 100) await redis.del(...ks.slice(j, j + 100));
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
            if (s === 'files' && L?.rid && RID_RE.test(L.rid)) { if (!(await removeFiles(`class/${L.rid}/${lid}/`, deadline))) return false; }
            if (s === 'redis') {
                // 판서 장부는 lib/strokes.js 의 ledger(lid) 와 같은 두 해시다(감사 3차 L2)
                const keys = [K.strokes(lid, 'count'), K.strokes(lid, 'person'), `class:quiz:live:${lid}`, pollCountKey(lid)];
                // 문서 쓰기 전에 실패해 문서 id 로 찾을 수 없는 키(등록된 것만)와 그 등록 해시
                const reg = await redis.hgetall(lessonKeysKey(lid));
                keys.push(...Object.keys(reg || {}), lessonKeysKey(lid));
                // 투표 원표: polls 문서 id 마다 하나(문서는 다음 subs 단계에서 지운다)
                for (const pid of await listIds(fb, `${lpath}/polls`)) keys.push(pollKey(lid, pid));
                await delKeys(keys);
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

    async function purgeRoom(rid, deadline) {
        if (!RID_RE.test(rid)) throw new Error('class_ 밖 경로를 지우려 함: 반 id ' + rid);
        const fb = scopedFb(rawFb, deadline);
        const rpath = `class_rooms/${rid}`;
        const R = await fb.get(rpath);
        let { i, pos } = await readStage(rid, ROOM_STAGES);
        for (; i < ROOM_STAGES.length; i++, pos = '') {
            const s = ROOM_STAGES[i];
            await saveStage(rid, s, pos);
            if (s === 'dm') {
                const sids = await collectSids(fb, `${rpath}/dm`, `${rpath}/access/now`, R?.sids);
                for (const sid of sids) {
                    if (pos && sid < pos) continue;
                    await saveStage(rid, s, sid);
                    if (!(await removeCollection(fb, `${rpath}/dm/${sid}/msgs`, deadline))) return false;
                }
                if (!(await removeCollection(fb, `${rpath}/dm`, deadline))) return false;
            }
            if (s === 'files') { if (!(await removeFiles(`class/${rid}/`, deadline))) return false; }
            if (s === 'tree') {
                // 순서에 넣기 전에 그만두면 prep/main 문서 없이 아래 모음만 남는다. 목록에는 부모 문서가 있는 것만 나오므로 직접 비운다(아스트라 R3-3)
                for (const name of Object.keys(ROOM_TREE.prep)) if (!(await removeCollection(fb, `${rpath}/prep/main/${name}`, deadline))) return false;
                // access 는 dm 의 sid 모으기에 쓰므로 tree 단계(dm 뒤)에서 지운다
                for (const name of Object.keys(ROOM_TREE)) if (!(await removeTree(fb, `${rpath}/${name}`, ROOM_TREE[name], deadline))) return false;
            }
            if (s === 'redis') {
                const idx = await redis.hgetall(roomKeysKey(rid));
                // roomKeysKey 해시: 이름으로 다시 만들 수 없는 키(예: 퀴즈 생성 캐시 class:quizgen:<rid>:<원문 해시>)를 모듈이 등록하는 곳
                const keys = Object.keys(idx || {}).filter(k => k.startsWith('class:'));
                // 퀴즈 정답 키와 원표: 회차 문서(count)로 다시 만든다(문서는 다음 tree 단계에서 지운다)
                for (const qid of await listIds(fb, `${rpath}/quizzes`)) {
                    let token;
                    do {
                        const { docs, next } = await fb.list(`${rpath}/quizzes/${qid}/runs`, { pageSize: 300, pageToken: token });
                        for (const d of docs) {
                            keys.push(quizKeyKey(rid, qid, d.id));
                            const n = Number(d.data?.count) || (Array.isArray(d.data?.items) ? d.data.items.length : 0) || QUIZ_MAX_ITEMS;
                            for (let q = 0; q < Math.min(n, QUIZ_MAX_ITEMS); q++) keys.push(quizBallotKey(rid, qid, d.id, q));
                        }
                        token = next;
                    } while (token);
                }
                // 학생 코드 색인: rooms.js 가 class:roomcodes:<rid> 해시(번호 → 코드 HMAC)에 남긴다
                const codes = await redis.hgetall(K.roomCodes(rid));
                for (const h of Object.values(codes || {})) keys.push(K.code(String(h)));
                keys.push(K.roomCodes(rid));
                const seats = Math.max(0, Math.min(60, Number(R?.seats) || 30));
                for (let no = 1; no <= seats; no++) keys.push(K.block(rid, no));
                keys.push(roomKeysKey(rid));
                await delKeys(keys);
            }
            if (s === 'doc') await fb.delete(rpath);
            if (now() > deadline && i < ROOM_STAGES.length - 1) return false;
        }
        await redis.hdel(K.purge, rid);
        await redis.del(stageKey(rid));
        return true;
    }

    const enqueue = (id, at = now()) => redis.hset(K.purge, { [id]: at });

    // 한 번 실행(매일 cron): 기한 지난 수업과 반을 대기열에 넣고, 대기열을 시간 상한까지 지운다.
    // 반을 지울 때 그 반의 수업도 함께 대기열에 넣는다(반이 먼저 사라져도 수업은 closeAt 으로도 걸린다).
    async function run({ budgetMs = 50000 } = {}) {
        const start = now(), deadline = start + budgetMs;
        const fb = scopedFb(rawFb, deadline);
        const out = { lessonsQueued: 0, roomsQueued: 0, teachersRemoved: 0, done: 0, left: 0, timedOut: false };
        // 동의서 약속: 마지막 로그인 뒤 1년 동안 쓰지 않은 교사는 탈퇴와 같이 지운다(감사 3차 L3).
        // 질의는 단일 필드 범위 하나(복합 색인 필요 없음). 반과 수업은 아래 대기열 처리가 지운다.
        // 인증 기록 삭제는 scoped 가 아닌 원래 어댑터로 부른다(scoped 에는 deleteAuthUser 가 없을 수 있음)
        const idle = await fb.query('class_teachers', { where: [['lastLoginAt', '<', start - TEACHER_IDLE]], limit: 50 });
        for (const d of idle) {
            if (now() > deadline) break;
            await require('./rooms').withdrawTeacher({ fb: rawFb, redis, now }, d.id);
            out.teachersRemoved++;
        }
        // 인증 기록 삭제가 실패해 남은 교사 uid 를 다시 지운다(감사 4차 M2)
        const { AUTH_RETRY_KEY } = require('./rooms');
        out.authRetried = 0;
        for (const uid of Object.keys((await redis.hgetall(AUTH_RETRY_KEY)) || {})) {
            if (now() > deadline) break;
            // 그 사이 다시 동의해 교사 문서가 생겼으면 살아 있는 계정이므로 인증 기록을 지우지 않고 목록에서만 뺀다(감사 5차 N1)
            if (await rawFb.get(`class_teachers/${uid}`)) { await redis.hdel(AUTH_RETRY_KEY, uid); out.authKept = (out.authKept || 0) + 1; continue; }
            try { await rawFb.deleteAuthUser(uid); await redis.hdel(AUTH_RETRY_KEY, uid); out.authRetried++; }
            catch (e) { console.warn('[class] 인증 기록 다시 지우기 실패:', safeErr(e)); }
        }
        // 멈춘 업로드: 최근 30일 안에 닫히는(또는 아직 열린) 수업의 assets 가운데 하루 넘게 uploading 인 것(단일 필드 범위 질의 하나, 색인 필요 없음)
        out.stuckUploads = 0;
        const recent = await fb.query('class_lessons', { where: [['closeAt', '>=', start - LESSON_KEEP]], limit: 300 });
        for (const l of recent) {
            if (now() > deadline) break;
            const rid = l.data?.rid;
            if (!LID_RE.test(l.id) || !RID_RE.test(rid || '')) continue;
            const { docs } = await fb.list(`class_lessons/${l.id}/assets`, { pageSize: 300 });
            for (const a of docs) {
                // dropped: 할당은 이미 돌려줬고 파일 지우기만 남은 것(lib/materials.js dropUploads, L13). 하루를 기다리지 않는다
                if (a.data?.status !== 'dropped' && (a.data?.status !== 'uploading' || !(Number(a.data?.at) < start - UPLOAD_STUCK))) continue;
                if (!/^[A-Za-z0-9_-]+$/.test(a.id)) continue;
                if (!(await removeFiles(`class/${rid}/${l.id}/${a.id}/`, deadline))) break;
                await fb.delete(`class_lessons/${l.id}/assets/${a.id}`);
                out.stuckUploads++;
            }
        }
        const lessons = await fb.query('class_lessons', { where: [['closeAt', '<', start - LESSON_KEEP]], limit: 200 });
        for (const d of lessons) { await enqueue(d.id, start); out.lessonsQueued++; }
        const rooms = await fb.query('class_rooms', { where: [['createdAt', '<', schoolYearStart(start)]], limit: 100 });
        for (const d of rooms) {
            const ls = await fb.query('class_lessons', { where: [['rid', '==', d.id]], limit: 500 });
            for (const l of ls) await enqueue(l.id, start);
            await enqueue(d.id, start); out.roomsQueued++;
        }
        // 수업(l…)을 반(r…)보다 먼저 지운다: 수업 정리가 반의 권한 문서로 옛 sid 를 모으기 때문
        const q = Object.keys((await redis.hgetall(K.purge)) || {}).sort((a, b) => (a[0] === b[0] ? (a < b ? -1 : 1) : a[0] === 'l' ? -1 : 1));
        for (const id of q) {
            if (now() > deadline) { out.timedOut = true; break; }
            let ok = false;
            if (/^l[a-z0-9]{12}$/.test(id)) ok = await purgeLesson(id, deadline);
            else if (/^r[a-z0-9]{12}$/.test(id)) ok = await purgeRoom(id, deadline);
            else { await redis.hdel(K.purge, id); continue; }   // 모르는 항목은 버린다(쭘 대기열은 다른 키라 섞이지 않음)
            if (ok) out.done++; else { out.timedOut = true; break; }
        }
        out.left = Object.keys((await redis.hgetall(K.purge)) || {}).length;
        return out;
    }

    return { run, purgeLesson, purgeRoom, enqueue, schoolYearStart };
}

module.exports = { createPurge, TEACHER_IDLE, schoolYearStart, LESSON_KEEP, LESSON_SUBS, ROOM_TREE, stageKey, roomKeysKey, lessonKeysKey, UPLOAD_STUCK, pollKey, pollCountKey, quizKeyKey, quizBallotKey };
