'use strict';
// 출입 확인 미들웨어 — 교사(구글 ID 토큰)와 학생(출입증 pt). 모양은 docs/advisor/PHASE1-CONTRACT.md, 시험 가짜는 tests/fakes/fake-auth.js.
//   teacher()  : Authorization: Bearer <구글 ID 토큰> 검증 → req.teacher = { uid, name }
//   ownRoom()  : teacher 뒤. :rid 반의 주인(owner == uid)인지 → req.room
//   student()  : X-Class-Pass: <pt> 검증 → req.student = { rid, no, sid, ver }
// 학생 자격은 서버 쓰기 때마다 권한 문서(class_rooms/{rid}/access/now)의 그 번호 ver 와 sid 를 다시 견준다(설계서 5-3).
// 그래서 퇴장, 코드 새로 뽑기, 번호 넘기기가 그 순간 쓰기를 막는다. 24시간 막힘도 함께 본다.
const U = require('./shared/util');
const { K } = require('./shared/redis');

const accessPath = rid => `class_rooms/${rid}/access/now`;

function sendErr(res, e) {
    const status = e.status || 500;
    if (status >= 500 && !e.code) console.error('[class auth]', e);
    res.status(status).json({ error: e.code || 'server_error', message: status >= 500 && !e.code ? '잠시 뒤에 다시 하세요.' : e.message, ...(e.extra || {}) });
}
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(e => sendErr(res, e));

function createAuth({ fb, redis, google, now = Date.now }) {
    function teacher() {
        return wrap(async (req, res, next) => {
            const h = String(req.get('Authorization') || '');
            const m = /^Bearer\s+(.+)$/i.exec(h);
            U.check(m, 401, 'login_required', '구글로 먼저 로그인하세요.');
            let who;
            try { who = await google.verify(m[1].trim()); }
            catch (e) { U.fail(e.status || 401, e.code || 'id_token_invalid', e.message || '로그인 정보가 올바르지 않습니다.'); }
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

module.exports = { createAuth, wrap, sendErr, accessPath };
