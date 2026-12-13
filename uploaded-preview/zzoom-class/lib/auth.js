'use strict';
// 출입 확인 미들웨어 — 교사(구글 ID 토큰)와 학생(출입증 pt). 모양은 docs/advisor/PHASE1-CONTRACT.md, 시험 가짜는 tests/fakes/fake-auth.js.
//   teacher()  : Authorization: Bearer <구글 ID 토큰> 검증 → req.teacher = { uid, name }
//   ownRoom()  : teacher 뒤. :rid 반의 주인(owner == uid)인지 → req.room
//   student()  : X-Class-Pass: <pt> 검증 → req.student = { rid, no, sid, ver }
// 학생 자격은 서버 쓰기 때마다 권한 문서(class_rooms/{rid}/access/now)의 그 번호 ver 와 sid 를 다시 견준다(설계서 5-3).
// 그래서 퇴장, 코드 새로 뽑기, 번호 넘기기가 그 순간 쓰기를 막는다. 24시간 막힘도 함께 본다.
const U = require('./shared/util');
const { K, incrEx } = require('./shared/redis');

const accessPath = rid => `class_rooms/${rid}/access/now`;
const CONSENT_VER = 7;   // 동의 문구 판 번호(rooms.js 가 다시 내보냄). 문구가 바뀌면 올린다

// 4xx 는 우리 ClassError 문구를 그대로, 5xx 는 내부 사정(구글 API 원문 등)을 숨기고 일반 문구로(감사 F11)
function sendErr(res, e) {
    const status = e.status || 500;
    if (status >= 500) console.error('[class]', e && e.code, e && e.message);
    const ours = e instanceof U.ClassError;
    if (ours) return res.status(status).json({ error: e.code || 'error', message: e.message, ...(e.extra || {}) });
    // 우리 오류가 아니면(구글 API, 저장소 등) 원문을 내보내지 않는다. 409(충돌)와 503 은 다시 해도 되는 오류
    const code = status === 409 ? 'conflict' : status === 503 ? 'unavailable' : status === 404 ? 'not_found' : 'server_error';
    res.status(status >= 400 && status < 600 ? status : 500).json({ error: code, message: '잠시 뒤에 다시 하세요.' });
}
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(e => sendErr(res, e));

function createAuth({ fb, redis, google, now = Date.now, env = process.env }) {
    const teacherAuthLimit = 120;
    const teacherAuthWindowSec = 60;
    const minute = () => Math.floor(now() / (teacherAuthWindowSec * 1000));
    const retryAfter = () => Math.max(1, Math.ceil((teacherAuthWindowSec * 1000 - (now() % (teacherAuthWindowSec * 1000))) / 1000));
    function clientIp(req) {
        if (env.VERCEL) {
            const trusted = String(req.get('x-real-ip') || req.get('x-vercel-forwarded-for') || '').split(',')[0].trim();
            if (trusted) return trusted;
        }
        return req.socket?.remoteAddress || 'unknown';
    }
    async function rateTeacherAuth(req, res) {
        // IP 원문은 Redis 키에 넣지 않는다. 이 제한기는 교사 Google 인증에만 적용한다.
        const ipHash = U.sha256(clientIp(req));
        let count;
        try {
            count = await incrEx(redis, K.rl(ipHash, 'teacher_auth_ip', minute()), teacherAuthWindowSec + 1);
        } catch {
            U.fail(503, 'auth_rate_store_unavailable', '로그인 확인을 잠시 사용할 수 없습니다.');
        }
        if (count > teacherAuthLimit) {
            const seconds = retryAfter();
            res.set('Retry-After', String(seconds));
            U.fail(429, 'rate_limited', '로그인 요청이 너무 많아요. 잠시 뒤에 다시 해요.', { retryAfter: seconds });
        }
    }
    function teacher() {
        return wrap(async (req, res, next) => {
            const h = String(req.get('Authorization') || '');
            const m = /^Bearer\s+(.+)$/i.exec(h);
            U.check(m, 401, 'login_required', '구글로 먼저 로그인하세요.');
            await rateTeacherAuth(req, res);
            let who;
            try { who = await google.verify(m[1].trim()); }
            catch (e) {
                if ((e.status || 401) >= 500) U.fail(503, 'google_unavailable', '구글 로그인 확인이 잠시 안 돼요. 다시 해 주세요.');
                U.fail(401, e.code || 'id_token_invalid', e.message || '로그인 정보가 올바르지 않습니다.');
            }
            req.teacher = { uid: who.uid, name: who.name };
            next();
        });
    }
    function ownRoom() {
        return wrap(async (req, res, next) => {
            const rid = req.params.rid;
            U.check(U.RID_RE.test(String(rid || '')), 404, 'not_found', '반이 없습니다.');
            const room = await fb.get(`class_rooms/${rid}`);
            U.check(room, 404, 'not_found', '반이 없습니다.');
            U.check(req.teacher && room.owner === req.teacher.uid, 403, 'not_owner', '이 반의 선생님만 할 수 있습니다.');
            // 동의 판 번호가 바뀌면 다시 동의하기 전까지 반 운영을 막는다(감사 F6)
            const t = await fb.get(`class_teachers/${req.teacher.uid}`);
            U.check(t && t.consentVer === CONSENT_VER, 403, 'consent_required', '개인정보 수집에 다시 동의해 주세요.', { consentVer: CONSENT_VER });
            req.room = { ...room, rid };
            next();
        });
    }
    // 출입증 확인만(미들웨어 밖에서도 씀: /refresh 등)
    async function checkPass(raw) {
        U.check(typeof raw === 'string' && raw.length >= 16 && raw.length <= 100, 401, 'pass_required', '다시 코드를 넣어 들어오세요.');
        const g = U.parseJson(await redis.get(K.pt(U.sha256(raw))));
        U.check(g && g.rid && g.no, 401, 'pass_invalid', '출입 정보가 없거나 끝났습니다. 다시 코드를 넣어 들어오세요.');
        const blocked = U.parseJson(await redis.get(K.block(g.rid, g.no)));
        if (blocked) {
            const until = Number(blocked.until || blocked) || 0;
            U.check(!(until > now()), 403, 'blocked', '선생님이 수업에서 내보냈어요.', { until });
        }
        const acc = await fb.get(accessPath(g.rid));
        const seat = acc?.seats?.[String(g.no)];
        U.check(seat && seat.ver === g.ver && seat.sid === g.sid, 401, 'pass_revoked', '선생님이 내보냈거나 코드가 바뀌었어요. 다시 코드를 넣어 들어오세요.');
        return { rid: g.rid, no: g.no, sid: g.sid, ver: g.ver, access: acc };
    }
    function student() {
        return wrap(async (req, res, next) => {
            const s = await checkPass(String(req.get('X-Class-Pass') || ''));
            req.student = { rid: s.rid, no: s.no, sid: s.sid, ver: s.ver };
            req.access = s.access;
            next();
        });
    }
    return { teacher, ownRoom, student, checkPass };
}

module.exports = { createAuth, wrap, sendErr, accessPath, CONSENT_VER };
