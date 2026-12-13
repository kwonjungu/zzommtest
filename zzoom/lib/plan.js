'use strict';
// 수업 순서와 진행(아스트라 T03 D-T03-4, D-T03-5, docs/advisor/MVP-CONTRACT.md).
// - 순서: class_lessons/{lid}/plan/main = { items:[{id, kind:'page', assetId, n, pageNo} | {id, kind:'question', qid}], ver, nextPageNo }
//   tabs:[{id, name}] 는 과목 탭, 항목마다 tab. 빈 칠판은 assetId 가 빈 쪽 항목. 질문도 pageNo 를 하나 가진다(빈 쪽).
//   교사만 읽는다. pageNo 는 쪽 항목을 처음 넣을 때 nextPageNo 에서 받아 영원히 고정한다(빼도 다시 쓰지 않음).
//   그래서 질문을 끼워 넣거나 순서를 옮겨도 판서 쪽 번호와 지우기 세대가 바뀌지 않는다.
// - 현재 단계: 수업 문서 class_lessons/{lid} 의 step = {id, kind, pageNo, qid, pid}, stepVer, revealed(공개한 pageNo 배열), page(= 마지막 쪽 pageNo, 옛 화면 호환),
//   asked = {qid: pid}(이미 낸 질문). 학생은 수업 문서만 읽으므로 아직 오지 않은 쪽과 질문은 보이지 않는다.
// - 진행은 트랜잭션에서 stepVer 를 비교해 두 번 누르기와 늦은 요청을 막는다. 같은 stepId 와 같은 ver 는 그대로 돌려준다(되풀이 안전).
// - 질문 단계로 가면 그 질문을 낸다(publish). 앞 단계가 질문이면 그 질문 접수를 닫는다(close). 뒤로 가서 이미 낸 질문으로 돌아가도 다시 내지 않는다.
const express = require('express');
const U = require('./shared/util');
const { K, incrEx } = require('./shared/redis');
const { readLessonGate, assertConsent } = require('./lessons');

const LIMIT = { items: 400, pages: 200, revealed: 200, tabs: 12, tabName: 12 };
const RATE = { editPerSec: 10, stepPerSec: 10 };
const ITEM_RE = /^[pq][a-z0-9]{6,20}$/;
const ASSET_RE = /^a[a-z0-9]{6,20}$/;
const QID_RE = /^[a-z][a-z0-9]{6,20}$/;

const lessonPath = lid => `class_lessons/${lid}`;
const planPath = lid => `class_lessons/${lid}/plan/main`;
const assetPath = (lid, aid) => `class_lessons/${lid}/assets/${aid}`;
const draftPath = (lid, qid) => `class_lessons/${lid}/drafts/${qid}`;
const emptyPlan = () => ({ items: [], ver: 0, nextPageNo: 1 });

// 질문 도우미: lib/polls.js(E 줄)가 publishDraft, closePoll 을 내보내면 그것을 쓴다. 없으면 질문 단계는 501.
function defaultHooks({ fb, redis, now }) {
    let polls = {};
    try { polls = require('./polls'); } catch { polls = {}; }
    return {
        ready: typeof polls.publishDraft === 'function' && typeof polls.closePoll === 'function',
        publish: (lid, qid) => polls.publishDraft(fb, redis, lid, qid, now),
        close: (lid, pid) => polls.closePoll(fb, redis, lid, pid, now)
    };
}

// 과목 탭: 한 수업 안에 여러 개. 항목마다 tab 을 갖고, 탭이 없던 옛 순서는 첫 탭 하나로 본다
const FIRST_TAB = { id: 't0', name: '수업' };
function withTabs(p) {
    const plan = p || emptyPlan();
    const tabs = Array.isArray(plan.tabs) && plan.tabs.length ? plan.tabs : [FIRST_TAB];
    const known = new Set(tabs.map(x => x.id));
    return { ...plan, tabs, items: plan.items.map(it => (known.has(it.tab) ? it : { ...it, tab: tabs[0].id })) };
}

function createRouter({ fb, redis, auth, now = Date.now, questionHooks }) {
    const router = express.Router();
    router.use(express.json({ limit: '64kb' }));
    const hooks = questionHooks || defaultHooks({ fb, redis, now });
    const hooksReady = questionHooks ? true : hooks.ready;
    const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

    async function rate(id, bucket, max, windowSec) {
        const w = Math.floor(now() / (windowSec * 1000));
        let n;
        try { n = await incrEx(redis, K.rl(id, bucket, w), windowSec + 1); }
        catch { U.fail(503, 'redis_down', '잠시 쓸 수 없습니다(저장소 장애).'); }
        if (n > max) U.fail(429, 'rate_limited', '요청이 너무 잦습니다. 잠시 뒤에 다시 하세요.', { retryAfter: windowSec });
    }
    async function ownLesson(req) {
        const lid = req.params.lid;
        U.check(U.LID_RE.test(lid), 404, 'not_found', '수업이 없습니다.');
        const lesson = await fb.get(lessonPath(lid));
        U.check(lesson, 404, 'not_found', '수업이 없습니다.');
        const room = await fb.get(`class_rooms/${lesson.rid}`);
        U.check(room && room.owner === req.teacher.uid, 403, 'not_owner', '이 반의 선생님만 할 수 있습니다.');
        await assertConsent(fb, req.teacher.uid);
        return { lid, lesson };
    }
    // 진행 중 수업인지(트랜잭션 안). 자동 닫기 시각이 지났으면 닫힌 것으로 본다.
    async function liveIn(tx, lid, rid, t) {
        const g = await readLessonGate(p => tx.get(p), lid, rid, t);
        const live = !g.expired && g.lesson.status === 'live' && g.access && g.access.liveLid === lid;
        return { ...g, live };
    }

    // 순서 보기(교사)
    router.get('/lessons/:lid/plan', auth.teacher(), wrap(async (req, res) => {
        const { lid, lesson } = await ownLesson(req);
        const plan = withTabs(await fb.get(planPath(lid)));
        // 문서 탭 이름(교사 화면). 장부 문서(meta)와 덜 올라간 자료는 뺀다
        const listed = await fb.list(`class_lessons/${lid}/assets`, { pageSize: 300 });
        const assets = (listed.docs || []).filter(d => d.data?.status === 'ready').map(d => ({ id: d.id, name: d.data.name || '', pages: Number(d.data.pages) || 0 }));
        res.json({ lid, plan, assets, step: lesson.step || null, stepVer: Number(lesson.stepVer) || 0 });
    }));

    // 순서 편집(교사). op: add_pages {assetId, pages:[n...], at?} | add_question {qid, at?} | remove {id} | move {id, to} | remove_asset {assetId}(그 문서 쪽 모두)
    //   add_board {name?, tab?}(빈 칠판) | add_tab {name} | rename_tab {id, name} | remove_tab {id}(담긴 내용까지) | order {tab, ids}(그 탭 항목을 이 차례로) | remove_items {ids}. add_* 는 tab 을 받으면 그 탭 끝에, after(항목 id)를 받으면 그 뒤에 넣는다
    // 끝난 수업도 준비용으로는 편집하지 않는다(진행 중이거나 막 연 수업만).
    router.post('/lessons/:lid/plan', auth.teacher(), wrap(async (req, res) => {
        const { lid, lesson } = await ownLesson(req);
        await rate(req.teacher.uid, 'plan_edit', RATE.editPerSec, 1);
        const b = req.body || {};
        U.check(Number.isInteger(b.baseVer) && b.baseVer >= 0, 400, 'bad_ver', '순서 판 번호가 필요합니다.');
        const op = String(b.op || '');
        U.check(['add_pages', 'add_question', 'remove', 'move', 'remove_asset', 'add_board', 'add_tab', 'rename_tab', 'remove_tab', 'order', 'remove_items'].includes(op), 400, 'bad_op', '알 수 없는 편집입니다.');
        // 미리 읽어 둘 문서(자산, 질문 초안)는 트랜잭션 밖 검증용. 트랜잭션 안에서 다시 읽는다.
        let pages = [];
        if (op === 'add_pages') {
            U.check(ASSET_RE.test(String(b.assetId || '')), 400, 'bad_asset', '자료가 올바르지 않습니다.');
            U.check(Array.isArray(b.pages) && b.pages.length >= 1 && b.pages.length <= LIMIT.pages, 400, 'bad_pages', '넣을 쪽을 골라 주세요.');
            pages = b.pages.map(Number);
            U.check(pages.every(n => Number.isInteger(n) && n >= 1 && n <= LIMIT.pages), 400, 'bad_pages', '쪽 번호가 올바르지 않습니다.');
        }
        if (op === 'remove_asset') U.check(ASSET_RE.test(String(b.assetId || '')), 400, 'bad_asset', '자료가 올바르지 않습니다.');
        if (op === 'add_question') U.check(QID_RE.test(String(b.qid || '')), 400, 'bad_qid', '질문이 올바르지 않습니다.');
        if (op === 'remove' || op === 'move') U.check(ITEM_RE.test(String(b.id || '')), 400, 'bad_item', '항목이 올바르지 않습니다.');
        const ids = op === 'order' || op === 'remove_items' ? b.ids : [];
        U.check(Array.isArray(ids) && ids.length <= LIMIT.items && ids.every(x => ITEM_RE.test(String(x))) && new Set(ids).size === ids.length, 400, 'bad_item', '항목이 올바르지 않습니다.');
        const name = U.str(b.name, LIMIT.tabName);
        if (op === 'add_tab' || op === 'rename_tab') U.check(name, 400, 'bad_name', '과목 이름을 적어 주세요.');
        const t = now();
        const out = await fb.runTransaction(async tx => {
            const g = await liveIn(tx, lid, lesson.rid, t);
            const plan = withTabs(await tx.get(planPath(lid)));
            let asset = null, draft = null;
            if (op === 'add_pages') asset = await tx.get(assetPath(lid, b.assetId));
            if (op === 'add_question') draft = await tx.get(draftPath(lid, b.qid));
            if (!g.live) return { closed: true };
            if (plan.ver !== b.baseVer) return { stale: plan };
            let items = plan.items.slice();
            let tabs = plan.tabs, made = '';
            const tabOf = id => items.find(x => x.id === id)?.tab;
            // 넣을 탭: 받은 탭, 없으면 at 앞 항목의 탭, 그것도 없으면 지금 보여 주는 탭
            const tab = b.tab !== undefined ? b.tab : (Number.isInteger(b.at) && items[b.at - 1]?.tab) || tabOf(g.lesson.step?.id) || tabs[0].id;
            if (['add_pages', 'add_question', 'add_board'].includes(op) && !tabs.some(x => x.id === tab)) return { err: [404, 'no_tab', '그 과목 탭이 없습니다.'] };
            if (b.after !== undefined) {   // 자리는 항목 id 로 받아 여기서 다시 센다(그사이 다른 창이 순서를 바꿨어도 맞게)
                const i = items.findIndex(x => x.id === b.after && x.tab === tab);
                if (i >= 0) b.at = i + 1; else delete b.at;
            }
            const tabEnd = items.reduce((m, x, i) => (x.tab === tab ? i + 1 : m), items.length);
            const at = Number.isInteger(b.at) ? Math.max(0, Math.min(items.length, b.at)) : tabEnd;
            let nextPageNo = Number(plan.nextPageNo) || 1;
            if (op === 'add_pages') {
                if (!asset || asset.status !== 'ready') return { err: [409, 'asset_not_ready', '자료가 아직 다 올라가지 않았습니다.'] };
                if (pages.some(n => n > Number(asset.pages))) return { err: [400, 'bad_pages', '자료에 없는 쪽입니다.'] };
                if (nextPageNo - 1 + pages.length > LIMIT.pages) return { err: [409, 'page_limit', `수업 한 번에 쪽은 ${LIMIT.pages}개까지입니다.`] };
                if (items.length + pages.length > LIMIT.items) return { err: [409, 'plan_limit', '순서에 넣을 수 있는 수를 넘었습니다.'] };
                const add = pages.map(n => ({ id: U.newId('p'), kind: 'page', assetId: b.assetId, n, pageNo: nextPageNo++, tab }));
                items.splice(at, 0, ...add);
            } else if (op === 'add_question') {
                if (!draft) return { err: [404, 'no_draft', '준비한 질문이 없습니다.'] };
                if (items.some(x => x.kind === 'question' && x.qid === b.qid)) return { err: [409, 'dup_question', '이미 순서에 있는 질문입니다.'] };
                if (items.length + 1 > LIMIT.items) return { err: [409, 'plan_limit', '순서에 넣을 수 있는 수를 넘었습니다.'] };
                // 질문도 쪽 번호를 하나 갖는다: 그 과목에서 보여 준 자료가 아직 없으면 이 빈 쪽 위에 질문을 띄운다(앞 과목 자료가 남지 않게)
                if (nextPageNo > LIMIT.pages) return { err: [409, 'page_limit', `수업 한 번에 쪽은 ${LIMIT.pages}개까지입니다.`] };
                items.splice(at, 0, { id: U.newId('q'), kind: 'question', qid: b.qid, pageNo: nextPageNo++, tab });
            } else if (op === 'add_board') {
                if (nextPageNo > LIMIT.pages) return { err: [409, 'page_limit', `수업 한 번에 쪽은 ${LIMIT.pages}개까지입니다.`] };
                if (items.length + 1 > LIMIT.items) return { err: [409, 'plan_limit', '순서에 넣을 수 있는 수를 넘었습니다.'] };
                made = U.newId('p');
                items.splice(at, 0, { id: made, kind: 'page', assetId: '', n: 0, pageNo: nextPageNo++, name: name || '빈 칠판', tab });
            } else if (op === 'add_tab') {
                if (tabs.length >= LIMIT.tabs) return { err: [409, 'tab_limit', `과목 탭은 ${LIMIT.tabs}개까지예요.`] };
                made = U.newId('t');
                tabs = [...tabs, { id: made, name }];
            } else if (op === 'order') {
                const mine = items.filter(x => x.tab === b.tab), by = new Map(mine.map(x => [x.id, x]));
                if (!mine.length || ids.length !== mine.length || !ids.every(x => by.has(x))) return { err: [409, 'bad_order', '내용이 그사이 바뀌었어요. 다시 해 주세요.'] };
                const seq = ids.map(x => by.get(x));
                items = items.map(x => (x.tab === b.tab ? seq.shift() : x));
            } else if (op === 'remove_items') {
                if (ids.includes(g.lesson.step?.id)) return { err: [409, 'current_item', '지금 보여 주는 내용은 뺄 수 없어요. 다른 내용으로 넘긴 뒤 빼 주세요.'] };
                items = items.filter(x => !ids.includes(x.id));
            } else if (op === 'rename_tab' || op === 'remove_tab') {
                if (!tabs.some(x => x.id === b.id)) return { err: [404, 'no_tab', '그 과목 탭이 없습니다.'] };
                if (op === 'rename_tab') tabs = tabs.map(x => (x.id === b.id ? { ...x, name } : x));
                else {
                    if (tabs.length === 1) return { err: [409, 'last_tab', '마지막 과목 탭은 닫을 수 없어요.'] };
                    if (tabOf(g.lesson.step?.id) === b.id) return { err: [409, 'current_item', '지금 수업 중인 과목이에요. 다른 과목으로 옮긴 뒤 닫아 주세요.'] };
                    tabs = tabs.filter(x => x.id !== b.id); items = items.filter(x => x.tab !== b.id);
                }
            } else if (op === 'remove_asset') {
                const mine = items.filter(x => x.kind === 'page' && x.assetId === b.assetId);
                if (!mine.length) return { err: [404, 'no_item', '순서에 없는 문서입니다.'] };
                if (mine.some(x => x.id === g.lesson.step?.id)) return { err: [409, 'current_item', '지금 보여 주는 문서는 뺄 수 없어요. 다른 문서로 옮긴 뒤 빼 주세요.'] };
                items = items.filter(x => !mine.includes(x));
            } else {
                const i = items.findIndex(x => x.id === b.id);
                if (i < 0) return { err: [404, 'no_item', '순서에 없는 항목입니다.'] };
                if (op === 'remove') {
                    if (g.lesson.step && g.lesson.step.id === b.id) return { err: [409, 'current_item', '지금 보여 주는 항목은 뺄 수 없습니다.'] };
                    items.splice(i, 1);   // pageNo 는 다시 쓰지 않는다(nextPageNo 그대로)
                } else {
                    U.check(Number.isInteger(b.to), 400, 'bad_to', '옮길 자리가 올바르지 않습니다.');
                    const [it] = items.splice(i, 1);
                    items.splice(Math.max(0, Math.min(items.length, b.to)), 0, it);
                }
            }
            const next = { items, tabs, ver: plan.ver + 1, nextPageNo };
            tx.set(planPath(lid), next);
            return { plan: next, made };
        });
        U.check(!out.closed, 409, 'lesson_closed', '수업이 끝났습니다.');
        if (out.stale) U.fail(409, 'stale_plan', '순서가 이미 바뀌었습니다. 다시 불러와 주세요.', { plan: out.stale });
        if (out.err) U.fail(out.err[0], out.err[1], out.err[2]);
        res.json({ lid, plan: out.plan, ...(out.made ? { id: out.made } : {}) });
    }));

    // 단계 진행(교사): {stepId, baseVer}. baseVer 는 지금 수업 문서의 stepVer.
    router.post('/lessons/:lid/step', auth.teacher(), wrap(async (req, res) => {
        const { lid, lesson } = await ownLesson(req);
        await rate(req.teacher.uid, 'plan_step', RATE.stepPerSec, 1);
        const b = req.body || {};
        U.check(ITEM_RE.test(String(b.stepId || '')), 400, 'bad_item', '항목이 올바르지 않습니다.');
        U.check(Number.isInteger(b.baseVer) && b.baseVer >= 0, 400, 'bad_ver', '진행 판 번호가 필요합니다.');
        const t = now();
        const out = await fb.runTransaction(async tx => {
            const g = await liveIn(tx, lid, lesson.rid, t);
            const plan = withTabs(await tx.get(planPath(lid)));
            if (!g.live) return { closed: true };
            const L = g.lesson, cur = L.step || null, curVer = Number(L.stepVer) || 0;
            // 같은 항목, 같은 판: 되풀이 안전(앞 요청의 응답을 놓친 재전송). 질문 출제가 덜 끝났으면 아래에서 마저 낸다.
            // 빠르게 두 번 누르면 둘째 요청은 앞 요청이 올린 판보다 하나 낮은 baseVer 로 온다 — 이것도 같은 요청으로 본다.
            if (cur && cur.id === b.stepId && (curVer === b.baseVer || curVer === b.baseVer + 1)) return { same: true, step: cur, stepVer: curVer, asked: L.asked || {} };
            if (curVer !== b.baseVer) return { stale: { step: cur, stepVer: curVer } };
            const item = plan.items.find(x => x.id === b.stepId);
            if (!item) return { err: [404, 'no_item', '순서에 없는 항목입니다.'] };
            if (item.kind === 'question' && !hooksReady) return { err: [501, 'questions_not_ready', '질문 기능이 아직 준비되지 않았습니다.'] };
            const asked = { ...(L.asked || {}) };
            const patch = { stepVer: curVer + 1 };
            if (item.kind === 'page') {
                const revealed = Array.isArray(L.revealed) ? L.revealed.slice() : [];
                if (item.assetId && !revealed.includes(item.pageNo)) { if (revealed.length >= LIMIT.revealed) revealed.shift(); revealed.push(item.pageNo); }
                patch.step = { id: item.id, kind: 'page', pageNo: item.pageNo, qid: '', pid: '' };
                patch.revealed = revealed;
                patch.page = item.pageNo;   // 옛 화면 호환: page 는 step.pageNo 와 같다
            } else {
                // 이미 낸 질문으로 돌아가면 같은 pid 를 보여 주고 다시 내지 않는다
                patch.step = { id: item.id, kind: 'question', pageNo: 0, qid: item.qid, pid: asked[item.qid] || '' };
                // 질문 아래에 깔 쪽: 지금 보던 쪽이 같은 과목이면 그대로, 아니면 그 과목에서 이미 보여 준 앞 쪽, 그것도 없으면 질문의 빈 쪽
                const i = plan.items.indexOf(item), seen = Array.isArray(L.revealed) ? L.revealed : [];
                const same = plan.items.find(x => x.kind === 'page' && x.pageNo === Number(L.page) && x.tab === item.tab && (cur || seen.includes(x.pageNo)));
                const before = plan.items.slice(0, i).reverse().find(x => x.kind === 'page' && x.tab === item.tab && seen.includes(x.pageNo));
                patch.page = (same || before)?.pageNo || item.pageNo || Number(L.page) || 1;
            }
            tx.update(lessonPath(lid), patch);
            return { step: patch.step, stepVer: patch.stepVer, prev: cur, asked };
        });
        U.check(!out.closed, 409, 'lesson_closed', '수업이 끝났습니다.');
        if (out.stale) U.fail(409, 'stale_step', '진행이 이미 바뀌었습니다.', out.stale);
        if (out.err) U.fail(out.err[0], out.err[1], out.err[2]);

        // 트랜잭션 뒤: 앞 질문 접수 닫기, 새 질문 내기. 늦게 도착한 다른 진행이 끼어들었으면(stepVer 바뀜) 결과를 붙이지 않는다.
        let step = out.step;
        if (!out.same && out.prev && out.prev.kind === 'question' && out.prev.pid && out.prev.id !== step.id) {
            try { await hooks.close(lid, out.prev.pid); } catch (e) { console.warn('[class] 앞 질문 닫기 실패:', e.message); }
        }
        if (step.kind === 'question' && !step.pid) {
            let pid = '';
            try { pid = (await hooks.publish(lid, step.qid))?.pid || ''; }
            catch (e) {
                // 두 번 누른 둘째 요청: 앞 요청이 내는 중이면 그대로 둔다(수업 문서에 pid 가 곧 적힌다)
                if (out.same && e?.code === 'publishing') return res.json({ lid, step, stepVer: out.stepVer, pending: true });
                U.fail(502, 'publish_failed', '질문을 내지 못했습니다. 다시 눌러 주세요.', { step, stepVer: out.stepVer });
            }
            U.check(pid, 502, 'publish_failed', '질문을 내지 못했습니다. 다시 눌러 주세요.', { step, stepVer: out.stepVer });
            const fin = await fb.runTransaction(async tx => {
                const l = await tx.get(lessonPath(lid));
                if (!l || Number(l.stepVer) !== out.stepVer || !l.step || l.step.id !== step.id) return { moved: true };
                const asked = { ...(l.asked || {}), [step.qid]: pid };
                const s2 = { ...l.step, pid };
                tx.update(lessonPath(lid), { step: s2, asked });
                return { step: s2 };
            });
            if (fin.moved) {
                // 그 사이 교사가 다음으로 넘어갔다: 방금 낸 질문은 바로 닫는다(열린 채 남지 않게)
                try { await hooks.close(lid, pid); } catch (e) { console.warn('[class] 늦은 질문 닫기 실패:', e.message); }
                U.fail(409, 'stale_step', '진행이 이미 바뀌었습니다.');
            }
            step = fin.step;
        }
        res.json({ lid, step, stepVer: out.stepVer });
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

module.exports = { createRouter, LIMIT, planPath, emptyPlan, withTabs };
