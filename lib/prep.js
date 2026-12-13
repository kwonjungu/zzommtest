'use strict';
// 다음 수업 준비함(사용자 결정 U-D3-2, 2026-12-13): 반마다 하나. 수업을 열기 전에 선생님이 문서, 질문, 빈 칠판을 담아 둔다.
// - 선생님만 읽는다. 학생은 수업 전에 아무것도 못 본다(학생 출입증 경로가 없고, Firestore 규칙도 교사만 읽기, 쓰기 없음).
// - 모양은 수업 순서(lib/plan.js)와 같다: class_rooms/{rid}/prep/main = { items, tabs, ver, nextPageNo, at }
//   그 아래 assets/{assetId}(자료 쪽 목록, 장부 meta), drafts/{qid}(준비한 질문). 쪽 그림은 Storage class/{rid}/prep/{assetId}/p{n}.webp, t{n}.webp
// - 편집은 수업과 같은 코드(plan.parseEdit, plan.applyEdit), 올리기는 lib/materials.js 의 같은 처리기(/rooms/:rid/prep/assets...)를 쓴다.
// - 수업을 열면(lib/lessons.js) takePrep 가 준비함을 그 수업의 plan, assets, drafts 로 옮긴다. 쪽 그림은 Storage 사본(materials.copyPages).
//   옮긴 뒤 준비함을 비운다. 열 때 keepPrep 이면 남겨 둔다. 옮기기가 실패하면 수업 쪽에 쓴 것을 치우고 준비함은 그대로 둔다.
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

// 준비함을 수업으로 옮긴다(수업을 막 연 뒤 lib/lessons.js 가 부른다). 준비함이 비었으면 아무것도 하지 않는다.
// 돌려주는 값 { moved, pages, questions, kept } — moved 는 옮긴 항목 수. 실패하면 던진다(수업 쪽에 쓴 파일과 문서는 치운 뒤).
async function takePrep({ fb, storage, now = Date.now }, rid, lid, { keep = false } = {}) {
    U.check(U.RID_RE.test(rid) && U.LID_RE.test(lid), 404, 'not_found', '반이 없습니다.');
    const src = await fb.get(planPath(rid));
    if (!src || !Array.isArray(src.items) || !src.items.length) return { moved: 0, pages: 0, questions: 0, kept: false };
    const p = plan.withTabs(src);
    const [la, ld] = await Promise.all([fb.list(`${planPath(rid)}/assets`, { pageSize: 300 }), fb.list(`${planPath(rid)}/drafts`, { pageSize: polls.LIMIT.drafts + 10 })]);
    const assets = new Map((la.docs || []).filter(d => ASSET_RE.test(d.id) && d.data?.status === 'ready').map(d => [d.id, d.data]));
    const drafts = new Map((ld.docs || []).filter(d => polls.QID_RE.test(d.id)).map(d => [d.id, d.data]));
    // 다 올라간 문서와 남아 있는 질문만 옮긴다(덜 올라간 문서의 쪽, 지워진 질문은 뺀다)
    const items = p.items.filter(it => it.kind === 'question' ? drafts.has(it.qid) : !it.assetId || assets.has(it.assetId));
    const used = [...new Set(items.filter(it => it.assetId).map(it => it.assetId))];
    const qids = items.filter(it => it.kind === 'question').map(it => it.qid);
    const st = storage || require('./shared/storage').createStorageFromEnv();
    U.check(!used.length || st, 503, 'no_storage', '자료 저장소가 아직 준비되지 않았어요.');
    const { copyPages, filePath: lessonFile } = require('./materials');
    const done = [], t = now();
    let pages = 0;
    const docs = [];
    try {
        for (const aid of used) {
            const a = assets.get(aid), n = Number(a.pages) || 0;
            done.push(aid);
            const thumbs = await copyPages(st, n, (k, th) => filePath(rid, aid, k, th), (k, th) => lessonFile(rid, lid, aid, k, th), '준비함의 문서 그림이 없어요. 문서를 다시 넣어 주세요.');
            pages += n;
            docs.push({ op: 'set', path: `class_lessons/${lid}/assets/${aid}`, data: { name: a.name || '수업 자료', pages: n, kind: a.kind, status: 'ready', got: Array.from({ length: n }, (_, i) => i + 1), thumbs, by: a.by || '', at: Number(a.at) || t, readyAt: t, fromPrep: true } });
        }
        if (pages) docs.push({ op: 'set', path: `class_lessons/${lid}/assets/meta`, data: { pages, at: t } });
        for (const qid of qids) {
            const d = drafts.get(qid);
            docs.push({ op: 'set', path: `class_lessons/${lid}/drafts/${qid}`, data: { ...polls.cleanQuestion(d), createdAt: Number(d.createdAt) || t, updatedAt: t } });
        }
        docs.push({ op: 'set', path: `class_lessons/${lid}/plan/main`, data: { items, tabs: p.tabs, ver: 1, nextPageNo: Number(p.nextPageNo) || 1 } });
        await fb.batch(docs);
    } catch (e) {
        for (const aid of done) await st.removePrefix(`class/${rid}/${lid}/${aid}/`).catch(() => {});
        throw e;
    }
    if (!keep) await clearPrep({ fb, storage: st }, rid).catch(e => console.warn('[class] 준비함 비우기 실패:', e.message));
    return { moved: items.length, pages, questions: qids.length, kept: !!keep };
}

// 준비함을 비운다(문서와 쪽 그림). 반 삭제 때는 lib/purge.js 가 반 나무(ROOM_TREE.prep)와 class/{rid}/ 로 지운다
async function clearPrep({ fb, storage }, rid) {
    U.check(U.RID_RE.test(rid), 404, 'not_found', '반이 없습니다.');
    for (const sub of ['assets', 'drafts']) {
        for (;;) {
            const { docs } = await fb.list(`${planPath(rid)}/${sub}`, { pageSize: 300 });
            if (!docs || !docs.length) break;
            await fb.batch(docs.map(d => ({ op: 'delete', path: `${planPath(rid)}/${sub}/${d.id}` })));
        }
    }
    await fb.delete(planPath(rid));
    if (storage) await storage.removePrefix(filesDir(rid));
}

function createRouter({ fb, redis, auth, now = Date.now }) {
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
            const cur = plan.withTabs(await tx.get(planPath(rid)));
            let asset = null, draft = null;
            if (e.op === 'add_pages') asset = await tx.get(assetPath(rid, b.assetId));
            if (e.op === 'add_question') draft = await tx.get(draftPath(rid, b.qid));
            if (cur.ver !== b.baseVer) return { stale: cur };
            const r = plan.applyEdit(cur, b, e, { asset, draft });
            if (r.err) return r;
            tx.set(planPath(rid), { ...r.plan, at: now() });
            return r;
        });
        if (out.stale) U.fail(409, 'stale_plan', '순서가 이미 바뀌었습니다. 다시 불러와 주세요.', { plan: out.stale });
        if (out.err) U.fail(out.err[0], out.err[1], out.err[2]);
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
            await fb.set(draftPath(rid, qid), doc);
            return res.status(201).json({ qid, draft: doc });
        }
        const qid = String(b.qid || '');
        U.check(polls.QID_RE.test(qid), 404, 'not_found', '준비한 질문이 없습니다.');
        U.check(op === 'delete', 400, 'bad_op', '알 수 없는 일이에요.');
        await fb.delete(draftPath(rid, qid));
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

module.exports = { createRouter, takePrep, clearPrep, planPath, assetPath, metaPath, draftPath, filePath };
