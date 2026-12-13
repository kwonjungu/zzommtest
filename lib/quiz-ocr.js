'use strict';
// 퀴즈 자동 만들기: 글자가 없는 쪽(사진, 스캔한 PDF)의 글을 Upstage Document OCR 로 읽는다(설계서 302줄, 사용자 2026-12-13 "ocr 해야지").
//   POST /rooms/:rid/quiz/ocr   몸은 그림 그대로(image/jpeg 또는 image/png, 4MB 까지) → { text, confidence }
// - 선생님이 화면에서 쪽 그림을 보고 골라 '글자 읽기'를 눌렀을 때만 온다. 한 번에 한 쪽. 학생 자료는 받지 않는다(동의서 4판 '맡기는 곳').
// - 보내기 직전 선생님이 '학생 얼굴, 이름, 글씨가 없는 수업 자료'라고 확인해야 한다(R4-02). 확인 표시가 없으면 400:
//   머리 X-Class-Confirmed: 1, 또는 그림 종류 꼬리표 image/jpeg;class-confirmed=1(지금 public/api.js 의 quizOcr 는 머리를 더 붙이지 못해 이 길을 쓴다)
// - 그림은 서버에 저장하지 않고 Upstage 로 넘긴 뒤 버린다. 읽은 글도 저장하지 않는다(선생님 화면으로만 돌려준다).
// - 횟수는 문제 만들기와 같은 시간당 상한(quiz-gen spend)을 쓴다.
const express = require('express');
const U = require('./shared/util');
const { wrap } = require('./auth');
const G = require('./quiz-gen');

const LIMIT = { bytes: 4 * 1024 * 1024, timeoutMs: 60000 };
const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const confirmedOf = req => req.get('X-Class-Confirmed') === '1' || /;\s*class-confirmed=1\s*(?:;|$)/i.test(req.get('Content-Type') || '');
// 파일 머리로 그림 종류를 확인한다(머리 글만 믿지 않는다)
function sniff(buf) {
    if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf.length > 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
    if (buf.length > 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
    return '';
}

async function callOcr({ fetchImpl, env, buf, type }) {
    const base = (env.UPSTAGE_BASE_URL || 'https://api.upstage.ai/v1').replace(/\/$/, '');
    const form = new FormData();
    form.append('model', 'ocr');
    form.append('document', new Blob([buf], { type }), 'page.' + TYPES[type]);
    const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), LIMIT.timeoutMs);
    let r;
    try { r = await fetchImpl(base + '/document-digitization', { method: 'POST', headers: { Authorization: 'Bearer ' + env.UPSTAGE_API_KEY }, body: form, signal: ctl.signal }); }
    catch { U.fail(504, 'ai_timeout', '글자를 읽는 데 너무 오래 걸렸어요. 다시 해 주세요.'); }
    finally { clearTimeout(tm); }
    let j = null; try { j = await r.json(); } catch { j = null; }
    if (r.ok) return { text: String(j?.text || '').trim(), confidence: Number(j?.confidence) || 0 };
    const code = String(j?.error?.code || j?.error?.type || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
    console.error('[class] upstage ocr', r.status, code);
    if (r.status === 429 && code === 'usage_limit_exceeded') U.fail(503, 'ai_quota', '이번 달 AI 사용 한도에 닿아 지금은 글자를 읽을 수 없어요.');
    if (r.status === 401 || r.status === 403) U.fail(503, 'ai_unavailable', '지금은 글자를 읽을 수 없어요.');
    U.fail(502, 'ocr_failed', '글자를 읽지 못했어요. 그림이 너무 흐리거나 작지 않은지 봐 주세요.');
}

function createRouter({ fb, redis, auth, now = Date.now, env = process.env, fetchImpl = fetch }) {
    const router = express.Router();
    router.post('/rooms/:rid/quiz/ocr', express.raw({ type: () => true, limit: LIMIT.bytes + 1 }), auth.teacher(), auth.ownRoom(), wrap(async (req, res) => {
        U.check(U.RID_RE.test(req.params.rid), 404, 'not_found', '반이 없습니다.');
        const { CONSENT_VER } = require('./auth');
        const me = await fb.get(`class_teachers/${req.teacher.uid}`);
        U.check(me && me.consentVer === CONSENT_VER, 403, 'consent_required', '개인정보 수집 동의를 먼저 해 주세요.');
        U.check(confirmedOf(req), 400, 'confirm_required', '보낼 쪽이 학생 얼굴, 이름, 글씨가 없는 수업 자료인지 확인해 주세요.');
        const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        U.check(buf.length > 0, 400, 'empty', '그림이 비어 있어요.');
        U.check(buf.length <= LIMIT.bytes, 413, 'too_big', '그림이 너무 커요(4MB 까지).');
        const type = sniff(buf);
        U.check(type, 415, 'not_image', 'JPG, PNG, WebP 그림만 읽을 수 있어요.');
        U.check(env.UPSTAGE_API_KEY, 503, 'no_ai', 'AI 연결 설정이 아직 없어요.');
        await G.spend(redis, req.teacher.uid, now());   // 외부 호출 바로 앞. OCR 은 다시 시도하지 않는다
        const out = await callOcr({ fetchImpl, env, buf, type });
        res.json(out);
    }));
    return router;
}

module.exports = { createRouter, sniff, LIMIT };
