'use strict';
// 쭘 수업 공통 도구(AIroom lib/zzoom/util.js 에서 복사해 수업용으로 고침)
const crypto = require('node:crypto');

class ClassError extends Error {
    constructor(status, code, message, extra) { super(message || code); this.status = status; this.code = code; this.extra = extra; }
}
const fail = (status, code, message, extra) => { throw new ClassError(status, code, message, extra); };
const check = (cond, status, code, message, extra) => { if (!cond) fail(status, code, message, extra); };

const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const hmac = (secret, s) => crypto.createHmac('sha256', String(secret)).update(String(s)).digest('hex');
const rand = n => crypto.randomBytes(n).toString('base64url');
const ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789';
function alnum(n) { const b = crypto.randomBytes(n); let s = ''; for (let i = 0; i < n; i++) s += ALNUM[b[i] % 36]; return s; }
// id 형식: 반 r+12, 수업 l+12, 기록 주인 s+12, 그 밖 문서 접두사+14
const newRid = () => 'r' + alnum(12);
const newLid = () => 'l' + alnum(12);
const newSid = () => 's' + alnum(12);
const newId = p => p + alnum(14);
const RID_RE = /^r[a-z0-9]{12}$/;
const LID_RE = /^l[a-z0-9]{12}$/;
const SID_RE = /^s[a-z0-9]{12}$/;
const ID_RE = /^[a-z][a-z0-9]{6,20}$/;

// 학생 개인 코드: 헷갈리는 글자(0 O 1 I L)를 뺀 대문자와 숫자 31자에서 8자리. 표시는 4자리씩 끊음(K7QM-3XPA)
const CODE_ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newCode() {
    let s = '';
    while (s.length < 8) { const b = crypto.randomBytes(1)[0]; if (b < 248) s += CODE_ABC[b % 31]; }  // 248 = 31*8, 치우침 없게
    return s;
}
const normCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/;
const showCode = c => c.slice(0, 4) + '-' + c.slice(4);

function parseJson(v) {
    if (v == null) return null;
    if (typeof v === 'string') { try { return JSON.parse(v); } catch { return null; } }
    return v;
}
// 보이지 않는 글자(서식 문자, 한글 채움 문자)는 빼고 센다: 별명이나 반 이름을 빈칸처럼 만들지 못하게(R4-4)
// 보이는 글자가 하나도 없으면(점자 빈칸, 결합 부호만, 넓은 빈칸 따위) 빈 글로 본다(R4-19)
const BLANK_RE = /[\p{White_Space}\p{C}\p{Z}\p{M}\u115F\u1160\u3164\uFFA0\u2800\u180E]/gu;
const hasVisible = s => String(s || '').replace(BLANK_RE, '').length > 0;
const str = (v, max) => { const s = (typeof v === 'string' ? v.replace(/[\p{Cf}\u115F\u1160\u3164\uFFA0]/gu, '').trim() : '').slice(0, max); return hasVisible(s) ? s : ''; };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const isNum = v => typeof v === 'number' && Number.isFinite(v);
// 오류 기록용 글: Upstash 오류 글 뒤에 붙는 명령 인자(학생 식별자, 별명, 답)를 잘라 낸다(R4-06). 모든 오류 기록이 이것을 쓴다
function safeErr(e) {
    const code = e && typeof e === 'object' && e.code ? String(e.code).replace(/[^\w.-]/g, '').slice(0, 40) : '';
    const msg = String(e && typeof e === 'object' ? (e.message || '') : (e || '')).split(/,?\s*command was:/i)[0].slice(0, 200);
    return code ? `${code} ${msg}` : msg;
}
function safeEqual(a, b) {
    const x = Buffer.from(String(a)), y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}

module.exports = { ClassError, fail, check, sha256, hmac, rand, alnum, newRid, newLid, newSid, newId, RID_RE, LID_RE, SID_RE, ID_RE,
    CODE_ABC, newCode, normCode, CODE_RE, showCode, parseJson, str, hasVisible, clamp, isNum, safeEqual, safeErr };
