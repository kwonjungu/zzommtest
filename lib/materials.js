'use strict';
// 수업 자료(쪽 그림) 서버 — 초기 앱 작업 줄 B(MVP-CONTRACT, 아스트라 T03 D-T03-1, D-T03-2).
// 원본 파일은 교사 기기에서만 다루고, 서버는 쪽마다 WebP 그림 한 장씩만 받는다(Vercel 4.5MB 요청 제한 안).
// 저장: Storage class/{rid}/{lid}/{assetId}/p{n}.webp(쪽), t{n}.webp(미리보기 320px). 클라이언트 직접 읽기와 쓰기는 없다.
// 학생은 서버가 출입증, 권한 문서(ver, sid, liveLid), 종료 시각, 공개 쪽(lesson.revealed)을 확인한 뒤에만 그림을 받는다.
//
// 경로
//   POST /lessons/:lid/assets                          교사: 자료 하나 등록(assetId 발급)
//   PUT  /lessons/:lid/assets/:assetId/pages/:n[?thumb=1] 교사: 쪽 그림(image/webp) 올리기
//   POST /lessons/:lid/assets/:assetId/done            교사: 모든 쪽이 왔으면 ready
//   GET  /lessons/:lid/library                         교사: 지난 수업(내 모든 반)의 문서 목록
//   POST /lessons/:lid/assets/copy {fromLid, assetId}  교사: 지난 수업 문서를 이 수업에 사본으로
//   GET  /lessons/:lid/assets/:assetId/pages/:n[?thumb=1] 교사: 순서에 넣기 전 미리보기(학생 불가)
//   GET  /lessons/:lid/pages/:pageNo[?thumb=1]         교사와 학생: 수업 순서(plan)의 쪽 번호로 그림 받기
// 다음 수업 준비함(lib/prep.js): 위의 assets, library, assets/copy 경로를 /rooms/:rid/prep 아래에도 같은 모양으로 둔다(선생님만).
//   저장은 class_rooms/{rid}/prep/main/assets/{assetId}, Storage class/{rid}/prep/{assetId}/. 쪽 번호 그림은 GET /rooms/:rid/prep/pages/:pageNo
const express = require('express');
const U = require('./shared/util');
const { K, incrEx } = require('./shared/redis');
const { readLessonGate, assertLessonWritable, assertConsent } = require('./lessons');
const prep = require('./prep');

const KINDS = ['pdf', 'image', 'pptx', 'hwp', 'hwpx'];
const LIMIT = {
    lessonPages: 200,            // 수업당 쪽(판서 쪽 상한과 같은 범위, T03 D-T03-1)
    pageBytes: 1024 * 1024,      // 쪽 그림 1 MiB
    thumbBytes: 64 * 1024,       // 미리보기 64 KiB
    pageEdge: 2000,              // 긴 변 2000px
    thumbEdge: 320,              // 미리보기 긴 변 320px
    name: 80
};
const RATE = { uploadPerMin: 600, studentPagePerMin: 60, teacherPagePerMin: 600 };
const ASSET_RE = /^a[a-z0-9]{12,14}$/;
const UPLOAD_IDLE = 10 * 60000;   // 쪽이 이만큼 안 올라오면 멈춘 업로드로 보고 쪽 할당을 돌려준다(L13)

const lessonPath = lid => `class_lessons/${lid}`;
const roomPath = rid => `class_rooms/${rid}`;
const assetPath = (lid, aid) => `class_lessons/${lid}/assets/${aid}`;
const assetMetaPath = lid => `class_lessons/${lid}/assets/meta`;   // 수업 전체 쪽 수 장부(교사만, 규칙은 assets 와 같음)
const planPath = lid => `class_lessons/${lid}/plan/main`;
const filePath = (rid, lid, aid, n, thumb) => `class/${rid}/${lid}/${aid}/${thumb ? 't' : 'p'}${n}.webp`;

// WebP 머리에서 너비와 높이를 읽는다. WebP 가 아니면 null.
// RIFF <크기> WEBP 뒤 첫 조각이 VP8(손실), VP8L(무손실), VP8X(확장) 가운데 하나다.
function webpSize(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 30) return null;
    if (buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') return null;
    const riff = buf.readUInt32LE(4);
    if (riff + 8 > buf.length + 1 || riff < 18) return null;   // 잘린 파일(머리의 크기보다 짧음)
    const tag = buf.toString('latin1', 12, 16);
    if (tag === 'VP8 ') {
        if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
        return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
    }
    if (tag === 'VP8L') {
        if (buf[20] !== 0x2f) return null;
        const b = buf.readUInt32LE(21);
        return { w: (b & 0x3fff) + 1, h: ((b >>> 14) & 0x3fff) + 1 };
    }
    if (tag === 'VP8X') return { w: buf.readUIntLE(24, 3) + 1, h: buf.readUIntLE(27, 3) + 1 };
    return null;
}

// 쪽 그림(그림과 미리보기)을 16개씩 나눠 Storage 안에서 복사한다. 쪽 그림이 없으면 404, 미리보기는 없어도 된다.
// 하나라도 실패하면 새 복사를 시작하지 않고, 하던 복사가 모두 끝난 뒤 처음 오류를 던진다. 먼저 던지면 부른 쪽이 정리한 뒤에 늦은 사본이 남는다(L12).
// from, to 는 (쪽 번호, 미리보기인가) 로 경로를 만든다. 돌려주는 값: 복사된 미리보기 쪽 번호(오름차순). 준비함 옮기기(lib/prep.js)도 쓴다
async function copyPages(st, pages, from, to, missing = '지난 수업 자료가 이미 지워졌어요. 파일을 다시 올려 주세요.') {
    const jobs = [];
    for (let n = 1; n <= pages; n++) jobs.push([n, false], [n, true]);
    const thumbs = [];
    let err = null;
    const work = async () => {
        for (let j = jobs.shift(); j && !err; j = jobs.shift()) {
            try {
                const ok = await st.copy(from(j[0], j[1]), to(j[0], j[1]));
                if (j[1]) { if (ok) thumbs.push(j[0]); } else U.check(ok, 404, 'no_file', missing);
            } catch (e) { err ||= e; }
        }
    };
    await Promise.all(Array.from({ length: 16 }, work));
    if (err) throw err;
    return thumbs.sort((x, y) => x - y);
}

// 자료 하나의 쪽 그림을 16개씩 나눠 지운다(없는 파일은 성공). 하나라도 실패하면 나머지를 마친 뒤 던진다
async function removePages(st, pages, file) {
    const jobs = [];
    for (let n = 1; n <= pages; n++) jobs.push(file(n, false), file(n, true));
    let err = null;
    const work = async () => { for (let p = jobs.shift(); p; p = jobs.shift()) { try { await st.remove(p); } catch (e) { err ||= e; } } };
    await Promise.all(Array.from({ length: 16 }, work));
    if (err) throw err;
}

function createRouter({ fb, redis, auth, storage, now = Date.now }) {
    const router = express.Router();
    // 저장소는 주입이 없으면 환경에서 처음 쓸 때 만든다(서비스 계정이 없으면 503)
    let store = storage || null;
    const getStore = () => {
        if (!store) store = require('./shared/storage').createStorageFromEnv();
        U.check(store, 503, 'no_storage', '자료 저장소가 아직 준비되지 않았어요.');
        return store;
    };

    const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
    async function rate(id, bucket, max, windowSec) {
        const w = Math.floor(now() / (windowSec * 1000));
        let n;
        try { n = await incrEx(redis, K.rl(id, bucket, w), windowSec + 1); }
        catch { U.fail(503, 'redis_down', '잠시 쓸 수 없습니다(저장소 장애).'); }
        if (n > max) U.fail(429, 'rate_limited', '요청이 너무 잦습니다. 잠시 뒤에 다시 하세요.', { retryAfter: windowSec });
    }
    // 교사: 수업의 반 주인과 동의 판
    async function ownLesson(req) {
        const lid = req.params.lid;
        U.check(U.LID_RE.test(lid), 404, 'not_found', '수업이 없습니다.');
        const lesson = await fb.get(lessonPath(lid));
        U.check(lesson, 404, 'not_found', '수업이 없습니다.');
        const room = await fb.get(roomPath(lesson.rid));
        U.check(room && room.owner === req.teacher.uid, 403, 'not_owner', '이 반의 선생님만 할 수 있습니다.');
        await assertConsent(fb, req.teacher.uid);
        return { lid, lesson };
    }
    const assetId = req => { const a = req.params.assetId; U.check(ASSET_RE.test(a), 404, 'not_found', '자료가 없습니다.'); return a; };
    const pageN = (v, max) => { const n = Number(v); U.check(Number.isInteger(n) && n >= 1 && n <= max, 400, 'bad_page', '쪽 번호가 올바르지 않습니다.'); return n; };
    const isThumb = req => req.query.thumb === '1';

    // 교사와 학생 둘 다 받는 경로: 학생 출입증 머리가 있으면 학생, 아니면 교사로 확인한다
    const teacherOrStudent = (req, res, next) => (req.get('X-Class-Pass') || req.get('X-Test-Student') ? auth.student() : auth.teacher())(req, res, next);

    const sendImage = (res, buf) => res.status(200).set({ 'Content-Type': 'image/webp', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }).send(buf);

    router.param('lid', (req, res, next, lid) => U.LID_RE.test(lid) ? next() : res.status(404).json({ error: 'not_found', message: '수업이 없습니다.' }));

    // 자료를 담는 곳(상자): 수업(class_lessons/{lid}) 또는 반의 다음 수업 준비함(class_rooms/{rid}/prep/main, lib/prep.js).
    // 올리기, 다 올림, 미리보기, 지난 수업에서 가져오기는 두 곳이 같은 코드를 쓴다. 상자마다 문서 경로와 Storage 경로만 다르다.
    async function lessonBox(req) {
        const { lid, lesson } = await ownLesson(req);
        return {
            lid, rid: lesson.rid,
            writable: () => assertLessonWritable(fb, lid, lesson.rid, now()),
            asset: aid => assetPath(lid, aid), meta: assetMetaPath(lid),
            file: (aid, n, thumb) => filePath(lesson.rid, lid, aid, n, thumb)
        };
    }
    // 준비함: auth.ownRoom() 이 반 주인과 동의 판을 이미 보았다. 수업을 열지 않았으므로 수업 상태는 보지 않는다
    function prepBox(req) {
        const rid = req.params.rid;
        return {
            lid: '', rid, writable: async () => prep.assertStill(await fb.get(prep.planPath(rid)), now()),   // 수업으로 옮기는 동안에는 올리지 않는다
            asset: aid => prep.assetPath(rid, aid), meta: prep.metaPath(rid),
            file: (aid, n, thumb) => prep.filePath(rid, aid, n, thumb)
        };
    }
    // 멈춘 업로드 치우기(L13). pick(자료) 가 참인 것의 할당을 돌려주고 쪽 그림과 문서를 지운다.
    // 할당은 uploading 에서 dropped 로 바꾸는 같은 트랜잭션에서 한 번만 돌려준다. 파일을 못 지우면 문서를 남겨 다음 등록이나 밤 정리(lib/purge.js)가 다시 지운다.
    async function dropUploads(box, pick) {
        const { docs } = await fb.list(box.meta.replace(/\/meta$/, ''), { pageSize: 300 });
        for (const d of docs || []) if (ASSET_RE.test(d.id) && (d.data?.status === 'dropped' || (d.data?.status === 'uploading' && pick(d.data)))) await dropUpload(box, d.id, pick);
    }
    async function dropUpload(box, aid, pick) {
        const a = await fb.runTransaction(async tx => {
            const cur = await tx.get(box.asset(aid)), meta = await tx.get(box.meta);
            if (cur?.status === 'dropped') return cur;
            if (cur?.status !== 'uploading' || !pick(cur)) return null;   // 그사이 다시 올라오거나 다 올라왔다
            tx.set(box.meta, { pages: Math.max(0, (Number(meta?.pages) || 0) - (Number(cur.pages) || 0)), at: now() });
            tx.update(box.asset(aid), { status: 'dropped' });
            return cur;
        });
        if (!a) return;
        try { await removePages(getStore(), Number(a.pages) || 0, (n, th) => box.file(aid, n, th)); await fb.delete(box.asset(aid)); }
        catch (e) { console.warn('[class] 멈춘 업로드 파일 지우기 실패(다음에 다시):', e.code || e.message); }
    }
    const dropped = [409, 'upload_dropped', '올리기가 멈춰 정리한 자료예요. 처음부터 다시 올려 주세요.'];
    const idleUpload = a => Math.max(Number(a.at) || 0, Number(a.upAt) || 0) < now() - UPLOAD_IDLE;
    const tooMany = used => [409, 'too_many_pages', `한 수업에는 자료를 ${LIMIT.lessonPages}쪽까지 올릴 수 있어요(지금 ${used}쪽, ${Math.max(0, LIMIT.lessonPages - used)}쪽 남음).`, { used, left: Math.max(0, LIMIT.lessonPages - used) }];

    const BOXES = [
        { base: '/lessons/:lid', guard: () => [auth.teacher()], box: lessonBox },
        { base: '/rooms/:rid/prep', guard: () => [auth.teacher(), auth.ownRoom()], box: prepBox }
    ];

    for (const { base, guard, box: getBox } of BOXES) {
        // 자료 등록: 쪽 수만큼 쪽 장부를 먼저 잡는다(수업당, 준비함당 200쪽)
        router.post(`${base}/assets`, express.json({ limit: '16kb' }), ...guard(), wrap(async (req, res) => {
            const box = await getBox(req);
            await box.writable();
            await rate(req.teacher.uid, 'assetnew', 30, 60);
            const b = req.body || {};
            const name = U.str(b.name, LIMIT.name) || '수업 자료';
            const pages = Number(b.pages);
            U.check(Number.isInteger(pages) && pages >= 1 && pages <= LIMIT.lessonPages, 400, 'bad_pages', `쪽 수는 1~${LIMIT.lessonPages} 입니다.`);
            U.check(KINDS.includes(b.kind), 400, 'bad_kind', '자료 종류가 올바르지 않습니다.');
            const aid = U.newId('a');
            const t = now();
            await dropUploads(box, idleUpload);
            const reserve = () => fb.runTransaction(async tx => {
                const used = Number((await tx.get(box.meta))?.pages) || 0;
                U.check(used + pages <= LIMIT.lessonPages, ...tooMany(used));
                tx.set(box.meta, { pages: used + pages, at: t });
                tx.set(box.asset(aid), { name, pages, kind: b.kind, status: 'uploading', got: [], thumbs: [], by: req.teacher.uid, at: t });
                return LIMIT.lessonPages - used - pages;
            });
            let left;
            try { left = await reserve(); }
            catch (e) {
                // 자리가 모자라면 같은 선생님이 같은 파일을 올리다 실패한 것부터 치우고 한 번 더(바로 다시 누른 경우)
                if (e.code !== 'too_many_pages') throw e;
                await dropUploads(box, a => !a.copy && a.by === req.teacher.uid && a.name === name && a.pages === pages && a.kind === b.kind);
                left = await reserve();
            }
            res.status(201).json({ assetId: aid, pages, left, maxBytes: LIMIT.pageBytes, maxEdge: LIMIT.pageEdge, thumbBytes: LIMIT.thumbBytes, thumbEdge: LIMIT.thumbEdge });
        }));

        // 쪽 그림 올리기: 몸은 image/webp 그대로. WebP 머리와 크기를 실제로 확인한다
        router.put(`${base}/assets/:assetId/pages/:n`,
            express.raw({ type: () => true, limit: LIMIT.pageBytes + 1 }),
            ...guard(), wrap(async (req, res) => {
                const box = await getBox(req);
                const aid = assetId(req);
                await box.writable();
                await rate(req.teacher.uid, 'upload', RATE.uploadPerMin, 60);
                const thumb = isThumb(req);
                const ct = String(req.get('content-type') || '').split(';')[0].trim().toLowerCase();
                U.check(ct === 'image/webp', 415, 'not_webp', '쪽 그림은 WebP 로 올려 주세요.');
                const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
                const maxBytes = thumb ? LIMIT.thumbBytes : LIMIT.pageBytes, maxEdge = thumb ? LIMIT.thumbEdge : LIMIT.pageEdge;
                U.check(buf.length > 0, 400, 'empty', '빈 그림입니다.');
                U.check(buf.length <= maxBytes, 413, 'too_big', `그림이 너무 커요(최대 ${Math.round(maxBytes / 1024)}KB).`);
                const size = webpSize(buf);
                U.check(size, 415, 'not_webp', 'WebP 그림이 아니거나 깨졌어요.');
                U.check(size.w >= 1 && size.h >= 1 && Math.max(size.w, size.h) <= maxEdge, 400, 'too_large_edge', `그림의 긴 변은 ${maxEdge}px 이하여야 해요.`);
                const a = await fb.get(box.asset(aid));
                U.check(a, 404, 'not_found', '자료가 없습니다.');
                U.check(a.status !== 'dropped', ...dropped);
                U.check(a.status === 'uploading', 409, 'asset_done', '이미 다 올린 자료입니다. 바꾸려면 새로 올려 주세요.');
                const n = pageN(req.params.n, a.pages);
                await getStore().put(box.file(aid, n, thumb), buf, 'image/webp');
                const gone = await fb.runTransaction(async tx => {
                    const cur = await tx.get(box.asset(aid));
                    if (!cur || cur.status === 'dropped') return true;
                    U.check(cur.status === 'uploading', 409, 'asset_done', '이미 다 올린 자료입니다.');
                    const key = thumb ? 'thumbs' : 'got';
                    const list = Array.isArray(cur[key]) ? cur[key] : [];
                    if (!list.includes(n)) tx.update(box.asset(aid), { [key]: [...list, n].sort((x, y) => x - y), upAt: now() });
                });
                if (gone) { await getStore().remove(box.file(aid, n, thumb)).catch(() => {}); U.fail(...dropped); }   // 저장하는 사이 치워진 자료: 그림을 남기지 않는다
                res.json({ ok: true, n, thumb, w: size.w, h: size.h });
            }));

        // 다 올림: 쪽 그림이 모두 왔는지 확인(미리보기는 없어도 됨)
        router.post(`${base}/assets/:assetId/done`, express.json({ limit: '4kb' }), ...guard(), wrap(async (req, res) => {
            const box = await getBox(req);
            const aid = assetId(req);
            const out = await fb.runTransaction(async tx => {
                const a = await tx.get(box.asset(aid));
                U.check(a, 404, 'not_found', '자료가 없습니다.');
                if (a.status === 'ready') return { pages: a.pages, already: true };
                U.check(a.status !== 'dropped', ...dropped);
                const got = new Set(a.got || []);
                const missing = [];
                for (let i = 1; i <= a.pages; i++) if (!got.has(i)) missing.push(i);
                U.check(missing.length === 0, 409, 'pages_missing', `아직 안 올라간 쪽이 있어요: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ' …' : ''}`, { missing: missing.slice(0, 200) });
                tx.update(box.asset(aid), { status: 'ready', readyAt: now() });
                return { pages: a.pages };
            });
            res.json({ ok: true, ...out });
        }));

        // 지난 수업 문서 목록: 내 반들의 최근 수업 12개에서. 같은 이름과 쪽 수는 가장 최근 것 하나만
        router.get(`${base}/library`, ...guard(), wrap(async (req, res) => {
            const { lid } = await getBox(req);
            await rate(req.teacher.uid, 'library', 20, 60);
            const rooms = await fb.query('class_rooms', { where: [['owner', '==', req.teacher.uid]], limit: 60 });
            const lists = await Promise.all(rooms.map(r => fb.query('class_lessons', { where: [['rid', '==', r.id]], limit: 300, select: ['closeAt'] }).then(ls => ls.map(l => ({ lid: l.id, at: Number(l.data?.closeAt) || 0, room: r.data?.name || '' })))));
            const recent = lists.flat().filter(l => l.lid !== lid).sort((a, b) => b.at - a.at).slice(0, 12);
            const got = await Promise.all(recent.map(l => fb.list(`class_lessons/${l.lid}/assets`, { pageSize: 50 }).then(x => (x.docs || []).filter(d => d.data?.status === 'ready').map(d => ({ lid: l.lid, assetId: d.id, name: d.data.name, pages: d.data.pages, room: l.room, at: Number(d.data.at) || 0 })))));
            const seen = new Set();
            const docs = got.flat().sort((a, b) => b.at - a.at).filter(d => { const k = `${d.name}|${d.pages}`; return !seen.has(k) && seen.add(k); }).slice(0, 30);
            res.json({ docs });
        }));

        // 지난 수업 문서를 이 상자에 사본으로(쪽 그림은 Storage 안에서 복사)
        router.post(`${base}/assets/copy`, express.json({ limit: '4kb' }), ...guard(), wrap(async (req, res) => {
            const box = await getBox(req);
            await box.writable();
            await rate(req.teacher.uid, 'assetnew', 30, 60);
            const fromLid = String(req.body?.fromLid || ''), src = String(req.body?.assetId || '');
            U.check(U.LID_RE.test(fromLid) && ASSET_RE.test(src), 404, 'not_found', '문서가 없습니다.');
            const from = await fb.get(lessonPath(fromLid));
            const room = from && await fb.get(roomPath(from.rid));
            U.check(room && room.owner === req.teacher.uid, 404, 'not_found', '문서가 없습니다.');   // 남의 문서는 있는지도 알리지 않는다
            const a = await fb.get(assetPath(fromLid, src));
            U.check(a && a.status === 'ready', 404, 'not_found', '문서가 없습니다.');
            const aid = U.newId('a'), t = now(), pages = Number(a.pages);
            await dropUploads(box, idleUpload);
            await fb.runTransaction(async tx => {
                const used = Number((await tx.get(box.meta))?.pages) || 0;
                U.check(used + pages <= LIMIT.lessonPages, ...tooMany(used));
                tx.set(box.meta, { pages: used + pages, at: t });
                tx.set(box.asset(aid), { name: a.name, pages, kind: a.kind, status: 'uploading', copy: true, got: [], thumbs: [], by: req.teacher.uid, at: t });
            });
            try {
                const thumbs = await copyPages(getStore(), pages, (n, th) => filePath(from.rid, fromLid, src, n, th), (n, th) => box.file(aid, n, th));
                await fb.update(box.asset(aid), { status: 'ready', readyAt: now(), got: Array.from({ length: pages }, (_, i) => i + 1), thumbs });
            } catch (e) {
                // 할당 돌려주기, 그림, 문서 순서로 치운다. 여기서 또 실패하면 문서가 남아 다음 등록이나 밤 정리가 이어서 치운다
                await dropUpload(box, aid, () => true).catch(x => console.warn('[class] 사본 정리 실패(다음에 다시):', x.code || x.message));
                throw e;
            }
            res.status(201).json({ assetId: aid, pages, name: a.name });
        }));

        // 선생님 미리보기: 순서에 넣기 전에 올린 자료의 쪽을 본다(학생은 이 경로를 못 씀)
        router.get(`${base}/assets/:assetId/pages/:n`, ...guard(), wrap(async (req, res) => {
            const box = await getBox(req);
            const aid = assetId(req);
            await rate(req.teacher.uid, 'tpage', RATE.teacherPagePerMin, 60);
            const a = await fb.get(box.asset(aid));
            U.check(a, 404, 'not_found', '자료가 없습니다.');
            const n = pageN(req.params.n, a.pages);
            const buf = await getStore().get(box.file(aid, n, isThumb(req)));
            U.check(buf, 404, 'no_file', '그림이 아직 없어요.');
            sendImage(res, buf);
        }));
    }

    // 준비함 순서의 쪽 번호로 그림 받기(선생님만. 학생은 준비함을 볼 수 없다)
    router.get('/rooms/:rid/prep/pages/:pageNo', auth.teacher(), auth.ownRoom(), wrap(async (req, res) => {
        const rid = req.params.rid;
        const pageNo = pageN(req.params.pageNo, 100000);
        await rate(req.teacher.uid, 'tpage', RATE.teacherPagePerMin, 60);
        const plan = await fb.get(prep.planPath(rid));
        const item = (plan?.items || []).find(it => it && it.kind === 'page' && it.pageNo === pageNo);
        U.check(item && ASSET_RE.test(String(item.assetId)), 404, 'not_found', '그 쪽이 없어요.');
        const buf = await getStore().get(prep.filePath(rid, item.assetId, Number(item.n), isThumb(req)));
        U.check(buf, 404, 'no_file', '그림이 아직 없어요.');
        sendImage(res, buf);
    }));

    // 수업 순서의 쪽 번호로 그림 받기(교사와 학생)
    router.get('/lessons/:lid/pages/:pageNo', teacherOrStudent, wrap(async (req, res) => {
        const lid = req.params.lid;
        const pageNo = pageN(req.params.pageNo, 100000);
        const thumb = isThumb(req);
        let lesson;
        if (req.student) {
            const s = req.student;
            U.check(!thumb, 403, 'teacher_only', '선생님만 볼 수 있어요.');
            await rate(`${s.rid}:${s.no}`, 'spage', RATE.studentPagePerMin, 60);
            const g = await readLessonGate(p => fb.get(p), lid, s.rid, now());
            lesson = g.lesson;
            U.check(!g.expired && lesson.status === 'live' && g.access && g.access.liveLid === lid, 409, 'lesson_closed', '수업이 끝났습니다.');
            // 실제 auth 가 이미 본 값이지만, 그림은 퇴장 뒤 한 장도 나가면 안 되므로 여기서도 권한 문서와 비교한다
            const seat = g.access?.seats?.[String(s.no)];
            U.check(seat && seat.ver === s.ver && seat.sid === s.sid, 401, 'pass_revoked', '다시 들어와 주세요.');
            const revealed = Array.isArray(lesson.revealed) ? lesson.revealed : [];
            U.check(revealed.includes(pageNo), 403, 'not_revealed', '아직 선생님이 보여 주지 않은 쪽이에요.');
        } else {
            const own = await ownLesson(req);
            lesson = own.lesson;
            await rate(req.teacher.uid, 'tpage', RATE.teacherPagePerMin, 60);
        }
        const plan = await fb.get(planPath(lid));
        const item = (plan?.items || []).find(it => it && it.kind === 'page' && it.pageNo === pageNo);
        U.check(item && ASSET_RE.test(String(item.assetId)), 404, 'not_found', '그 쪽이 없어요.');
        const buf = await getStore().get(filePath(lesson.rid, lid, item.assetId, Number(item.n), thumb));
        U.check(buf, 404, 'no_file', '그림이 아직 없어요.');
        sendImage(res, buf);
    }));

    // 이 라우터의 오류만 응답으로 바꾼다(남의 오류는 server.js 공통 처리기로)
    router.use((err, req, res, next) => {
        if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'too_big', message: '그림이 너무 커요.' });
        if (err instanceof U.ClassError) {
            if (err.status === 429 && err.extra?.retryAfter) res.set('Retry-After', String(err.extra.retryAfter));
            return res.status(err.status).json({ error: err.code, message: err.message, ...(err.extra || {}) });
        }
        next(err);
    });
    return router;
}

module.exports = { createRouter, webpSize, filePath, copyPages, LIMIT, KINDS, ASSET_RE };
