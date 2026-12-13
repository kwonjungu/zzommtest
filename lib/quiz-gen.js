'use strict';
// 자동 퀴즈 문항 만들기(설계서 7-6 2항, 어드바이저 D-Q01-3, Q02, Q03 확정본).
// 교사가 넣은 수업 자료 글만 받아 Upstage Solar 로 문항을 만든다. 학생 자료는 받지 않는다.
// - 모델은 날짜 붙은 판으로 고정(contributor 판은 쓰지 않음, 자료 1년 보관과 학습 사용 때문)
// - 구조화 출력 json_schema strict, 추론 끔(생략)
// - 근거 문장이 넣은 글에 실제로 없으면 버린다(지어낸 문항 막기). 정답이 근거에서 나오는지는 교사가 확인한다
// - 다시 시도는 429 too_many_requests, 5xx, 504 만 최대 2번. usage_limit_exceeded 는 다시 보내지 않는다
// - 캐시: 반, 원문 해시, 학년, 종류, 문항 수, 모델, 지침 판을 묶은 열쇠(class: Redis)
// 열쇠 UPSTAGE_API_KEY 가 없으면 503 no_ai.
const express = require('express');
const crypto = require('node:crypto');
const U = require('./shared/util');
const { wrap } = require('./auth');   // 동의 판 번호도 auth.js 가 단일 기준

const MODEL = 'solar-pro-4-260806';
const PROMPT_VER = 'q1';
const KINDS = ['mc4', 'ox', 'short', 'pair'];
const LIMIT = { textMin: 40, textMax: 20000, count: 10, countMin: 3, countMax: 15, retries: 2, timeoutMs: 45000, cacheSec: 30 * 86400, indexSec: 400 * 86400 };
const RETRY_STATUS = new Set([500, 502, 503, 504]);

// 한 모양에 종류(enum)와 종류별 칸(null 허용). oneOf, allOf 는 쓸 수 없다(Q01-laneA 2장).
const SCHEMA = {
    type: 'object', additionalProperties: false, required: ['items'],
    properties: {
        items: {
            type: 'array',
            items: {
                type: 'object', additionalProperties: false,
                required: ['kind', 'question', 'choices', 'answer', 'pairs', 'explain', 'evidence'],
                properties: {
                    kind: { type: 'string', enum: KINDS },
                    question: { type: 'string' },
                    choices: { type: ['array', 'null'], items: { type: 'string' } },       // mc4: 보기 4개
                    answer: { type: ['string', 'null'] },                                   // mc4: 보기 글 그대로, ox: 'O'|'X', short: 짧은 답
                    pairs: { type: ['array', 'null'], items: { type: 'object', additionalProperties: false, required: ['term', 'meaning'], properties: { term: { type: 'string' }, meaning: { type: 'string' } } } },
                    explain: { type: 'string' },
                    evidence: { type: 'string' }                                            // 넣은 글에서 그대로 옮긴 한 줄
                }
            }
        }
    }
};

const KIND_KO = { mc4: '사지선다', ox: 'OX', short: '짧은 답', pair: '낱말과 뜻 짝(낱말 3~5쌍)' };
function buildMessages(text, grade, kinds, count) {
    const sys = [
        '너는 초등학교 선생님을 돕는 퀴즈 출제 도우미다.',
        `초등학교 ${grade}학년이 읽을 수 있는 쉬운 말로, 아래 수업 자료에 있는 내용만으로 문항 ${count}개를 만든다.`,
        `문항 종류: ${kinds.map(k => KIND_KO[k]).join(', ')}. 종류를 고르게 섞는다.`,
        '규칙: 자료에 없는 사실을 지어내지 않는다. evidence 에는 정답의 근거가 되는 자료 속 문장을 한 글자도 바꾸지 말고 그대로 옮긴다.',
        '사지선다는 choices 에 서로 다른 보기 4개, answer 는 그 보기 가운데 하나를 그대로. OX 는 choices null, answer 는 O 또는 X. 짧은 답은 answer 에 10자 안팎 답. 낱말과 뜻 짝은 pairs 에 3~5쌍, choices 와 answer 는 null.',
        '쓰지 않는 칸은 null 로 둔다. explain 은 한두 문장.'
    ].join('\n');
    return [{ role: 'system', content: sys }, { role: 'user', content: '수업 자료:\n"""\n' + text + '\n"""' }];
}

// 보내기 전에 개인정보 꼴을 지운다(주민번호, 이메일, 전화번호, 주소). 꼴로만 찾으므로 완전하지 않다: 교사 확인(confirmed)과 함께 쓴다
const DASH = '\\-\\u2010-\\u2015\\u2212';
const SEP = `[${DASH}\\s.()]{0,3}`;
const MASK = '[가림]';
const PII = [
    new RegExp(`(?<!\\d)\\d{6}\\s*[${DASH}]\\s*[1-8]\\d{6}(?!\\d)`, 'g'),
    /[\w.+-]+@[\w-]+\.[\w.-]+/g,
    // +82 10 …, +82 (0)2 …, 0082 …, 그리고 + 를 빠뜨린 82-10-…
    new RegExp(`(?:\\+\\s?82|(?<!\\d)0082)${SEP}0?${SEP}\\d{1,2}${SEP}\\d{3,4}${SEP}\\d{4}(?!\\d)`, 'g'),
    new RegExp(`(?<!\\d)82${SEP}0?1[016-9]${SEP}\\d{3,4}${SEP}\\d{4}(?!\\d)`, 'g'),
    new RegExp(`(?<!\\d)\\(?0\\d{1,2}${SEP}\\d{3,4}${SEP}\\d{4}(?!\\d)`, 'g')
];
// 주소: 지역 이름만 있는 글("경기도의 특산물")과 "가로 5cm", "앞으로 3칸" 같은 수업 글은 남기고, 번호까지 붙은 것만 지운다
const ADDR = (() => {
    const sido = '(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충청?[남북]|전라?[남북]|경상?[남북]|제주)(?:특별자치시|특별자치도|특별시|광역시|시|도)?';
    const gu = '(?<![가-힣])(?!(?:다시|역시|혹시|잠시|즉시|당시|몇시|도시|접시|친구|지구|도구|축구|야구|농구|배구|피구|탁구|연구|화면|장면)\\s)[가-힣]{1,6}(?:시|군|구|읍|면)\\s+';
    const guTight = '[가-힣]{1,6}(?:시|군|구|읍|면)\\s*';   // 시도 이름 뒤에서는 붙여 쓴 것도
    const region = `(?:${sido}\\s*(?:${guTight}){0,3}|(?:${gu})(?:${guTight}){0,2})`;
    const region2 = `(?:${sido}\\s*(?:${guTight}){1,3}|(?:${gu})(?:${guTight}){1,2})`;
    const road = '(?!(?:가로|세로|서로|새로|바로|따로|별로|스스로|그대로|차례로|위로|아래로|뒤로|옆으로|앞으로)(?:\\s|\\d))[가-힣][가-힣\\d]{0,11}(?:(?<!으)로|길)(?:\\s*\\d{1,4}번?길)?';
    const no = `\\d{1,4}(?:\\s?[${DASH}]\\s?\\d{1,4})?(?!\\d)`;
    // 번호 뒤가 단위면 주소가 아니다(3명, 5 cm)
    const tail = '(?=번지|호|에|이|입|[^가-힣A-Za-z%℃°]|$)(?!\\.\\d)(?!\\s*(?:개|명|번|칸|시간|분|초|원|권|장|마리|대|바퀴|걸음|배|도|층|단계|가지|쪽|회|년|월|일|cm|mm|m|km|kg|g|L|mL)(?![가-힣A-Za-z]))';
    const unit = '\\d{1,4}\\s*동\\s*\\d{1,4}\\s*호(?![가-힣])';
    return [
        new RegExp(`${region}${road}\\s*${no}${tail}`, 'g'),                                   // 시군구 + 도로명 + 번호
        new RegExp(`[가-힣][가-힣\\d]{0,11}(?:로|길)\\s*\\d{1,4}번길\\s*${no}${tail}`, 'g'),     // 도로명 N번길 N
        new RegExp(`${region2}[가-힣\\d]{1,7}(?:읍|면|동|리|가)\\s*(?:산\\s*)?${no}(?:\\s*번지)?${tail}`, 'g'),   // 시도 시군구 + 동리 + 지번
        new RegExp(`(?:${region})?[가-힣\\d]{1,7}(?:읍|면|동|리|가)\\s*(?:산\\s*)?${no}\\s*번지`, 'g'),
        new RegExp(unit, 'g'),                                                                  // 101동 202호
        /\(\s*우?\s*\d{5}\s*\)/g,                                                              // (12345)
        /우편\s?번호\s*:?\s*\d{3}-?\d{2,3}(?!\d)/g
    ];
})();
function scrub(t) {
    // 전각 숫자와 기호를 반각으로, 보이지 않는 글자는 뺀다. 전체 NFKC 는 ①, ㉠, m² 같은 수업 글을 바꿔 버려 쓰지 않는다
    let s = t.replace(/[\uFF01-\uFF5E]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/\u3000/g, ' ').replace(/[\u200B-\u200D\u2060]/g, '');
    for (const re of [...PII, ...ADDR]) s = s.replace(re, MASK);
    return s;
}
const norm = s => String(s || '').replace(/\s+/g, '');

// 모델이 낸 문항 검사. 통과한 것만 돌려준다. 근거가 있어도 정답이 근거에서 나오는지는 교사 확인 몫(needsReview 고정)
function validateItems(items, text) {
    const src = norm(text), out = [], dropped = [];
    for (const it of Array.isArray(items) ? items : []) {
        const why = (() => {
            if (!it || !KINDS.includes(it.kind)) return 'kind';
            if (!U.str(it.question, 300)) return 'question';
            const ev = norm(it.evidence);
            if (ev.length < 4 || !src.includes(ev)) return 'evidence';
            if (it.kind === 'mc4') {
                if (!Array.isArray(it.choices) || it.choices.length !== 4) return 'choices';
                const cs = it.choices.map(c => U.str(c, 120));
                if (cs.some(c => !c) || new Set(cs).size !== 4) return 'choices';
                if (!cs.includes(U.str(it.answer, 120))) return 'answer';
            } else if (it.kind === 'ox') {
                if (!['O', 'X'].includes(String(it.answer || '').toUpperCase())) return 'answer';
            } else if (it.kind === 'short') {
                if (!U.str(it.answer, 40)) return 'answer';
            } else if (it.kind === 'pair') {
                if (!Array.isArray(it.pairs) || it.pairs.length < 3 || it.pairs.length > 5) return 'pairs';
                if (it.pairs.some(p => !U.str(p && p.term, 40) || !U.str(p && p.meaning, 120))) return 'pairs';
            }
            return '';
        })();
        if (why) { dropped.push(why); continue; }
        out.push({
            kind: it.kind,
            question: U.str(it.question, 300),
            choices: it.kind === 'mc4' ? it.choices.map(c => U.str(c, 120)) : null,
            answer: it.kind === 'ox' ? String(it.answer).toUpperCase() : it.kind === 'pair' ? null : U.str(it.answer, it.kind === 'mc4' ? 120 : 40),
            pairs: it.kind === 'pair' ? it.pairs.map(p => ({ term: U.str(p.term, 40), meaning: U.str(p.meaning, 120) })) : null,
            explain: U.str(it.explain, 300),
            evidence: U.str(it.evidence, 400),
            needsReview: true
        });
    }
    return { items: out, dropped };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
// Upstage 부르기. 다시 시도 대상만 최대 2번. 머리글이 알려 준 시각이 있으면 그만큼(최대 10초) 기다린다.
async function callSolar({ fetchImpl, env, messages, wait = sleep }) {
    const base = (env.UPSTAGE_BASE_URL || 'https://api.upstage.ai/v1').replace(/\/$/, '');
    const body = JSON.stringify({ model: MODEL, messages, response_format: { type: 'json_schema', json_schema: { name: 'quiz_items', strict: true, schema: SCHEMA } }, max_tokens: 6000, temperature: 0.3 });
    let last;
    for (let attempt = 0; attempt <= LIMIT.retries; attempt++) {
        let r;
        const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), LIMIT.timeoutMs);
        try {
            r = await fetchImpl(base + '/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.UPSTAGE_API_KEY }, body, signal: ctl.signal });
        } catch (e) {
            clearTimeout(tm); last = { status: 504, code: 'ai_timeout' };
            if (attempt < LIMIT.retries) { await wait(1000 * (attempt + 1)); continue; }
            break;
        }
        clearTimeout(tm);
        let j = null; try { j = await r.json(); } catch { j = null; }
        if (r.ok) {
            const ch = j && j.choices && j.choices[0];
            if (!ch || ch.finish_reason !== 'stop' || typeof ch.message?.content !== 'string') { last = { status: 502, code: 'ai_incomplete' }; break; }
            let parsed; try { parsed = JSON.parse(ch.message.content); } catch { last = { status: 502, code: 'ai_bad_json' }; break; }
            return { parsed, usage: j.usage || null };
        }
        const code = j && j.error && (j.error.code || j.error.type) || '';
        last = { status: r.status, code: String(code) };
        const retryable = (r.status === 429 && code !== 'usage_limit_exceeded') || RETRY_STATUS.has(r.status);
        if (!retryable || attempt === LIMIT.retries) break;
        const ra = Number(r.headers && r.headers.get && (r.headers.get('X-Upstage-RateLimit-Retry-After-Requests') || r.headers.get('retry-after')));
        const ms = ra > 1e9 ? ra * 1000 - Date.now() : ra > 0 ? ra * 1000 : 1000 * (attempt + 1);
        await wait(U.clamp(ms, 200, 10000));
    }
    if (last && last.status === 429 && last.code === 'usage_limit_exceeded') U.fail(503, 'ai_quota', '이번 달 AI 사용 한도에 닿아 지금은 퀴즈를 만들 수 없어요.');
    if (last && (last.status === 401 || last.status === 403)) U.fail(503, 'ai_unavailable', '지금은 퀴즈를 만들 수 없어요.');
    // 바깥 오류 code 는 그대로 내보내지 않는다. 영숫자만 잘라 로그에만 남긴다
    const own = last && ['ai_timeout', 'ai_incomplete', 'ai_bad_json'].includes(last.code);
    if (last && !own) console.error('[class] upstage', last.status, last.code.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40));
    U.fail(502, own ? last.code : 'ai_failed', 'AI 가 응답하지 않았어요. 잠시 뒤 다시 시도해 주세요.');
}

function cacheKey(rid, text, grade, kinds, count = LIMIT.count) {
    const h = crypto.createHash('sha256').update([text, grade, kinds.join(','), count, MODEL, PROMPT_VER].join('\u0000')).digest('hex').slice(0, 40);
    return `class:quizgen:${rid}:${h}`;
}

function createRouter({ fb, redis, auth, now = Date.now, env = process.env, fetchImpl = fetch, wait }) {
    const router = express.Router();
    router.use(express.json({ limit: '256kb' }));
    async function requireConsent(uid) {
        const { CONSENT_VER } = require('./auth');
        const t = await fb.get(`class_teachers/${uid}`);
        U.check(t && t.consentVer === CONSENT_VER, 403, 'consent_required', '개인정보 수집 동의를 먼저 해 주세요.');
    }

    router.post('/rooms/:rid/quiz/generate', auth.teacher(), auth.ownRoom(), wrap(async (req, res) => {
        U.check(U.RID_RE.test(req.params.rid), 404, 'not_found', '반이 없습니다.');
        await requireConsent(req.teacher.uid);
        const b = req.body || {};
        // 교사가 뽑힌 글을 화면에서 확인하고 '수업 자료'임을 밝혔을 때만 보낸다(T02 D-T02-5). 학생 글, 별명, 제출물을 자동으로 이어 붙이는 길은 두지 않는다
        U.check(b.confirmed === true, 400, 'confirm_required', '뽑힌 글을 확인하고, 학생 이름이나 학생 글이 없는 수업 자료인지 확인해 주세요.');
        const raw = typeof b.text === 'string' ? b.text : '';
        U.check(raw.trim().length >= LIMIT.textMin, 400, 'text_short', `수업 자료 글이 너무 짧아요(${LIMIT.textMin}자 이상).`);
        U.check(raw.length <= LIMIT.textMax, 413, 'text_long', `수업 자료 글은 ${LIMIT.textMax}자까지 넣을 수 있어요.`);
        const grade = Number(b.grade);
        U.check(Number.isInteger(grade) && grade >= 1 && grade <= 6, 400, 'bad_grade', '학년은 1~6 가운데 하나예요.');
        const kinds = [...new Set(Array.isArray(b.kinds) ? b.kinds : KINDS)].filter(k => KINDS.includes(k)).sort();
        U.check(kinds.length > 0, 400, 'bad_kinds', '문항 종류를 하나 이상 골라 주세요.');
        const count = b.count === undefined ? LIMIT.count : b.count;
        U.check(Number.isInteger(count) && count >= LIMIT.countMin && count <= LIMIT.countMax, 400, 'bad_count', `문항 수는 ${LIMIT.countMin}~${LIMIT.countMax} 가운데 하나예요.`);
        U.check(env.UPSTAGE_API_KEY, 503, 'no_ai', 'AI 연결 설정이 아직 없어요.');

        const text = scrub(raw.trim());
        const key = cacheKey(req.params.rid, text, grade, kinds, count);
        const hit = U.parseJson(await redis.get(key));
        if (hit && Array.isArray(hit.items)) return res.json({ ...hit, cached: true });

        const { parsed, usage } = await callSolar({ fetchImpl, env, messages: buildMessages(text, grade, kinds, count), wait });
        const { items, dropped } = validateItems(parsed && parsed.items, text);
        U.check(items.length > 0, 502, 'ai_no_items', '자료에서 근거를 찾을 수 있는 문항을 만들지 못했어요. 자료를 늘리거나 다시 시도해 주세요.');
        const out = { model: MODEL, promptVer: PROMPT_VER, grade, kinds, items: items.slice(0, count), dropped: dropped.length, at: now() };
        await redis.set(key, JSON.stringify(out), { ex: LIMIT.cacheSec });
        // 반 색인에 캐시 키 이름을 남겨, 탈퇴와 반 정리 때 정리 작업(lib/purge.js)이 지우게 한다(T2-L)
        await redis.hset(`class:roomkeys:${req.params.rid}`, { [key]: '1' });
        await redis.expire(`class:roomkeys:${req.params.rid}`, LIMIT.indexSec);
        res.json({ ...out, cached: false, usage: usage ? { in: usage.prompt_tokens, out: usage.completion_tokens } : null });
    }));
    return router;
}

// 이 파일이 내는 문항 모양({kind:'mc4'|'ox'|'short'|'pair', question, choices, answer(글), pairs})은
// lib/quiz.js 의 fromGenerated 가 퀴즈 서버 모양({type, q, choices, answer(보기 번호)})으로 바꿔 받는다(T02 형식 통일)
module.exports = { createRouter, MODEL, PROMPT_VER, KINDS, SCHEMA, LIMIT, scrub, validateItems, callSolar, cacheKey, buildMessages };
