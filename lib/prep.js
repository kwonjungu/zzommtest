'use strict';
// 다음 수업 준비함(사용자 결정 U-D3-2, 2026-12-13): 반마다 하나. 수업을 열기 전에 선생님이 문서, 질문, 빈 칠판을 담아 둔다.
// - 선생님만 읽는다. 학생은 수업 전에 아무것도 못 본다(학생 출입증 경로가 없고, Firestore 규칙도 교사만 읽기, 쓰기 없음).
// - 모양은 수업 순서(lib/plan.js)와 같다: class_rooms/{rid}/prep/main = { items, tabs, ver, nextPageNo, at }
//   그 아래 assets/{assetId}(자료 쪽 목록, 장부 meta), drafts/{qid}(준비한 질문). 쪽 그림은 Storage class/{rid}/prep/{assetId}/p{n}.webp, t{n}.webp
// - 편집은 수업과 같은 코드(plan.parseEdit, plan.applyEdit), 올리기는 lib/materials.js 의 같은 처리기(/rooms/:rid/prep/assets...)를 쓴다.
// - 수업을 열 때(lib/lessons.js): ① takePrep 가 준비함을 잠그고(moving, by) 쪽 그림만 새 수업 자리로 복사한다(materials.copyPages).
//   ② 수업을 여는 **바로 그 트랜잭션**에서 순서, 자료, 질문을 수업에 쓰고 준비함에서 지운다. 그래서 반쯤 열린 수업이나 주인 없는 자료가 생기지 않고,
//   열린 수업에 공개하지 않은 자료가 뒤늦게 덮이지도 않는다(아스트라 R3-1, R3-2). keepPrep 이면 준비함을 남긴다.
//   열지 못하면 복사한 그림만 치우고 잠금을 푼다.
//
// 경로(모두 선생님, 반 주인과 지금 판 동의)
//   GET  /rooms/:rid/prep/plan          { rid, plan, assets, step:null, stepVer:0 } (수업 GET /lessons/:lid/plan 과 같은 모양)
//   POST /rooms/:rid/prep/plan          수업과 같은 편집 몸 {op, baseVer, ...} → { rid, plan, id? }
//   GET  /rooms/:rid/prep/drafts        { drafts:[{qid, ...}] }
//   POST /rooms/:rid/prep/drafts        {op:'create', kind, question, options?} → 201 { qid, draft } | {op:'delete', qid}
const express = require('express');
const U = require('./shared/util');
const { K, incrEx } = require('./shared/redis');
const plan = require('./plan');
const polls = require('./polls');

const planPath = rid => `class_rooms/${rid}/prep/main`;
const assetPath = (rid, aid) => `class_rooms/${rid}/prep/main/assets/${aid}`;
const metaPath = rid => `class_rooms/${rid}/prep/main/assets/meta`;
const draftPath = (rid, qid) => `class_rooms/${rid}/prep/main/drafts/${qid}`;
const filePath = (rid, aid, n, thumb) => `class/${rid}/prep/${aid}/${thumb ? 't' : 'p'}${n}.webp`;
const filesDir = rid => `class/${rid}/prep/`;
const ASSET_RE = /^a[a-z0-9]{12,14}$/;
const RATE = { editPerSec: 10 };
const MOVE_MS = 90000;    // 옮기는 중 표시가 이보다 오래되면 죽은 요청으로 보고 다시 쓸 수 있게 한다

const isMoving = (main, t) => Number(main?.moving) > t - MOVE_MS;
const assertStill = (main, t) => U.check(!isMoving(main, t), 409, 'prep_moving', '지금 준비함으로 수업을 여는 중이에요. 잠시 뒤에 다시 해 주세요.');
const listPrep = async (fb, rid) => {
    const [la, ld] = await Promise.all([fb.list(`${planPath(rid)}/assets`, { pageSize: 300 }), fb.list(`${planPath(rid)}/drafts`, { pageSize: 300 })]);
    return {
        assets: new Map((la.docs || []).filter(d => ASSET_RE.test(d.id) && d.data?.status === 'ready').map(d => [d.id, d.data])),
        drafts: new Map((ld.docs || []).filter(d => polls.QID_RE.test(d.id)).map(d => [d.id, d.data]))
    };
};
const pagesOf = m => [...m.values()].reduce((n, a) => n + (Number(a.pages) || 0), 0);

// 준비함을 아직 없는 수업(lid)으로 옮길 채비를 한다: 잠그고 쪽 그림을 복사한다. 준비함이 비었으면 null.
// 실패하면 던진다(복사한 그림을 치우고 잠금을 푼 뒤).
// 돌려주는 것
//   info { moved, pages, questions, kept }
//   read(tx)   수업을 여는 트랜잭션에서 먼저 부른다. 잠금을 잃었으면(1분 반이 지나 다른 창이 고쳤으면) 409 로 던진다
//   write(tx)  같은 트랜잭션에서 수업에 쓰고 준비함에서 지운다
//   opened()   열린 뒤: 준비함의 쪽 그림을 지운다(문서는 이미 지워졌다)
//   failed()   열지 못했을 때: 복사한 그림을 지우고 잠금을 푼다
async function takePrep({ fb, storage, now = Date.now }, rid, lid, { keep = false } = {}) {
    U.check(U.RID_RE.test(rid) && U.LID_RE.test(lid), 404, 'not_found', '반이 없습니다.');
    const src = await fb.runTransaction(async tx => {
        const cur = await tx.get(planPath(rid));
        if (!cur || !Array.isArray(cur.items) || !cur.items.length) return null;
        assertStill(cur, now());
        tx.update(planPath(rid), { moving: now(), by: lid });
        return cur;
    });
    if (!src) return null;
    const mine = main => main?.by === lid && Number(main.moving) > 0;
    const copied = [];
    let st = null;
    const failed = async () => {
        for (const aid of copied) await st.removePrefix(`class/${rid}/${lid}/${aid}/`).catch(() => {});
        await fb.runTransaction(async tx => { if (mine(await tx.get(planPath(rid)))) tx.update(planPath(rid), { moving: 0 }); })
            .catch(e => console.warn('[class] 준비함 풀기 실패(1분 반 뒤 저절로 풀림):', U.safeErr(e)));
    };
    try {
        const p = plan.withTabs(src), { assets, drafts } = await listPrep(fb, rid);
        // 다 올라간 문서와 남아 있는 질문만 옮긴다(덜 올라간 문서의 쪽, 지워진 질문은 뺀다)
        const items = p.items.filter(it => it.kind === 'question' ? drafts.has(it.qid) : !it.assetId || assets.has(it.assetId));
        const used = [...new Set(items.filter(it => it.assetId).map(it => it.assetId))];
        const qids = items.filter(it => it.kind === 'question').map(it => it.qid);
        st = storage || require('./shared/storage').createStorageFromEnv();
        U.check(!used.length || st, 503, 'no_storage', '자료 저장소가 아직 준비되지 않았어요.');
        const { copyPages, filePath: lessonFile } = require('./materials');
        const t = now(), L = `class_lessons/${lid}`, docs = [];
        let pages = 0, meta = null;
        for (const aid of used) {
            const a = assets.get(aid), n = Number(a.pages) || 0;
            copied.push(aid);
            const thumbs = await copyPages(st, n, (k, th) => filePath(rid, aid, k, th), (k, th) => lessonFile(rid, lid, aid, k, th), '준비함의 문서 그림이 없어요. 문서를 다시 넣어 주세요.');
            pages += n;
            docs.push([`${L}/assets/${aid}`, { name: a.name || '수업 자료', pages: n, kind: a.kind, status: 'ready', got: Array.from({ length: n }, (_, i) => i + 1), thumbs, by: a.by || '', at: Number(a.at) || t, readyAt: t, fromPrep: true }]);
        }
        if (pages) docs.push([`${L}/assets/meta`, { pages, at: t }]);
        for (const qid of qids) docs.push([`${L}/drafts/${qid}`, { ...polls.cleanQuestion(drafts.get(qid)), createdAt: Number(drafts.get(qid).createdAt) || t, updatedAt: t }]);
        docs.push([`${L}/plan/main`, { items, tabs: p.tabs, ver: 1, nextPageNo: Number(p.nextPageNo) || 1 }]);
        return {
            info: { moved: items.length, pages, questions: qids.length, kept: !!keep }, failed,
            async read(tx) {
                const main = await tx.get(planPath(rid));
                U.check(mine(main), 409, 'prep_moving', '그사이 준비함이 바뀌었어요. 수업 열기를 다시 눌러 주세요.');
                meta = await tx.get(metaPath(rid));
            },
            write(tx) {
                for (const [path, data] of docs) tx.set(path, data);
                if (keep) return tx.update(planPath(rid), { moving: 0 });
                // 잠근 뒤에 본 것만 지운다(올리는 중인 문서는 남는다)
                for (const aid of assets.keys()) tx.delete(assetPath(rid, aid));
                for (const qid of drafts.keys()) tx.delete(draftPath(rid, qid));
                tx.delete(planPath(rid));
                const left = Math.max(0, (Number(meta?.pages) || 0) - pagesOf(assets));
                if (left) tx.set(metaPath(rid), { pages: left, at: t }); else tx.delete(metaPath(rid));
            },
            async opened() {
                if (!keep) for (const aid of assets.keys()) await st?.removePrefix(`${filesDir(rid)}${aid}/`).catch(e => console.warn('[class] 준비함 그림 지우기 실패(반을 지울 때 지워짐):', U.safeErr(e)));
            }
        };
    } catch (e) { await failed(); throw e; }
}

// 순서에서 빠진 문서와 질문을 치우고 쪽 수를 돌려준다(R3-6: 200쪽을 넣었다 빼면 더 넣지 못했다). gone: 방금 빠진 문서와 질문 id 만.
// 순서에 아직 넣지 않은 것은 다른 창에서 막 올린 것일 수 있어 건드리지 않는다
async function dropRemoved({ fb, storage, now }, rid, gone) {
    const st = storage || require('./shared/storage').createStorageFromEnv();
    for (const id of gone) {
        const ok = await fb.runTransaction(async tx => {
            const main = await tx.get(planPath(rid));
            if (isMoving(main, now()) || (main?.items || []).some(x => x.assetId === id || x.qid === id)) return false;   // 그사이 다시 넣었거나 수업으로 옮기는 중
            if (!ASSET_RE.test(id)) { tx.delete(draftPath(rid, id)); return false; }
            const a = await tx.get(assetPath(rid, id)), meta = await tx.get(metaPath(rid));
            if (!a) return false;
            tx.set(metaPath(rid), { pages: Math.max(0, (Number(meta?.pages) || 0) - (Number(a.pages) || 0)), at: now() });
            tx.delete(assetPath(rid, id));
            return true;
        });
        if (ok && st) await st.removePrefix(`${filesDir(rid)}${id}/`);
    }
}

function createRouter({ fb, redis, auth, storage, now = Date.now }) {
    const router = express.Router();
    router.use('/rooms/:rid/prep', express.json({ limit: '64kb' }));
    const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
    async function rate(id, bucket, max, windowSec) {
        const w = Math.floor(now() / (windowSec * 1000));
        let n;
        try { n = await incrEx(redis, K.rl(id, bucket, w), windowSec + 1); }
        catch { U.fail(503, 'redis_down', '잠시 쓸 수 없습니다(저장소 장애).'); }
        if (n > max) U.fail(429, 'rate_limited', '요청이 너무 잦습니다. 잠시 뒤에 다시 하세요.', { retryAfter: windowSec });
    }
    const own = () => [auth.teacher(), auth.ownRoom()];

    // 준비함 순서 보기(수업 순서 보기와 같은 모양)
    router.get('/rooms/:rid/prep/plan', ...own(), wrap(async (req, res) => {
        const rid = req.params.rid;
        const p = plan.withTabs(await fb.get(planPath(rid)));
        const listed = await fb.list(`${planPath(rid)}/assets`, { pageSize: 300 });
        const assets = (listed.docs || []).filter(d => d.data?.status === 'ready').map(d => ({ id: d.id, name: d.data.name || '', pages: Number(d.data.pages) || 0 }));
        res.json({ rid, plan: p, assets, step: null, stepVer: 0 });
    }));

    // 준비함 순서 편집: 수업과 같은 편집(지금 보여 주는 항목이 없으므로 '보고 있어서 못 뺌' 은 없다)
    router.post('/rooms/:rid/prep/plan', ...own(), wrap(async (req, res) => {
        const rid = req.params.rid;
        await rate(req.teacher.uid, 'plan_edit', RATE.editPerSec, 1);
        const b = req.body || {};
        const e = plan.parseEdit(b);
        const out = await fb.runTransaction(async tx => {
            const main = await tx.get(planPath(rid)), cur = plan.withTabs(main);
            assertStill(main, now());
            let asset = null, draft = null;
            if (e.op === 'add_pages') asset = await tx.get(assetPath(rid, b.assetId));
            if (e.op === 'add_question') draft = await tx.get(draftPath(rid, b.qid));
            if (cur.ver !== b.baseVer) return { stale: cur };
            const r = plan.applyEdit(cur, b, e, { asset, draft });
            if (r.err) return r;
            // 준비함은 아무도 보지 않았으니 다 비면 쪽 번호를 1부터 다시 쓴다(수업에서는 다시 쓰지 않는다)
            if (!r.plan.items.length) r.plan.nextPageNo = 1;
            const left = new Set(r.plan.items.map(x => x.assetId || x.qid));
            const gone = [...new Set(cur.items.map(x => x.assetId || x.qid))].filter(x => x && !left.has(x));
            tx.set(planPath(rid), { ...r.plan, at: now() });
            return { ...r, gone };
        });
        if (out.stale) U.fail(409, 'stale_plan', '순서가 이미 바뀌었습니다. 다시 불러와 주세요.', { plan: out.stale });
        if (out.err) U.fail(out.err[0], out.err[1], out.err[2]);
        if (out.gone.length) await dropRemoved({ fb, storage, now }, rid, out.gone).catch(e => console.warn('[class] 뺀 자료 치우기 실패:', U.safeErr(e)));
        res.json({ rid, plan: out.plan, ...(out.made ? { id: out.made } : {}) });
    }));

    // 준비한 질문(수업의 drafts 와 같은 모양, 검사는 polls.cleanQuestion)
    router.get('/rooms/:rid/prep/drafts', ...own(), wrap(async (req, res) => {
        const listed = await fb.list(`${planPath(req.params.rid)}/drafts`, { pageSize: polls.LIMIT.drafts });
        res.json({ drafts: (listed.docs || []).map(d => ({ qid: d.id, ...d.data })) });
    }));
    router.post('/rooms/:rid/prep/drafts', ...own(), wrap(async (req, res) => {
        const rid = req.params.rid, b = req.body || {};
        await rate(req.teacher.uid, 'pollnew', 20, 60);
        const op = b.op || 'create';
        if (op === 'create') {
            const q = polls.cleanQuestion(b);
            const listed = await fb.list(`${planPath(rid)}/drafts`, { pageSize: polls.LIMIT.drafts + 1 });
            U.check((listed.docs || []).length < polls.LIMIT.drafts, 409, 'draft_limit', `준비한 질문은 한 수업에 ${polls.LIMIT.drafts}개까지예요.`);
            const qid = U.newId('q'), t = now();
            const doc = { ...q, createdAt: t, updatedAt: t };
            await fb.runTransaction(async tx => { assertStill(await tx.get(planPath(rid)), now()); tx.set(draftPath(rid, qid), doc); });
            return res.status(201).json({ qid, draft: doc });
        }
        const qid = String(b.qid || '');
        U.check(polls.QID_RE.test(qid), 404, 'not_found', '준비한 질문이 없습니다.');
        U.check(op === 'delete', 400, 'bad_op', '알 수 없는 일이에요.');
        await fb.runTransaction(async tx => { assertStill(await tx.get(planPath(rid)), now()); tx.delete(draftPath(rid, qid)); });
        res.json({ ok: true, qid });
    }));

    router.use((err, req, res, next) => {
        if (err instanceof U.ClassError) {
            if (err.status === 429 && err.extra?.retryAfter) res.set('Retry-After', String(err.extra.retryAfter));
            return res.status(err.status).json({ error: err.code, message: err.message, ...(err.extra && err.status !== 429 ? err.extra : {}) });
        }
        if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'bad_json', message: '요청 형식이 올바르지 않습니다.' });
        next(err);
    });
    return router;
}

module.exports = { createRouter, takePrep, assertStill, planPath, assetPath, metaPath, draftPath, filePath };
