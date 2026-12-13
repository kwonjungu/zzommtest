'use strict';
// Firebase 맞춤 토큰 클레임(설계서 5-3). uid 는 cl_ + 무작위, 번호나 별명을 넣지 않는다.
const U = require('./util');
const HOUR = 3600000;
// role: 'teacher' | 'student'. lid 가 있으면 수업 토큰. until = min(만료 후보들)
function claimsFor({ role, rid, no = 0, sid = '', ver = 0, lid = '', lessonCloseAt = Infinity, now = Date.now() }) {
    const until = Math.min(now + HOUR, lid ? lessonCloseAt : Infinity);
    const c = { cl: 1, role, rid, until };
    if (role === 'student') Object.assign(c, { no, sid, ver });
    if (lid) c.lid = lid;
    return c;
}
async function issueToken(fb, claims) {
    const uid = 'cl_' + U.alnum(20);
    return { token: await fb.createCustomToken(uid, claims), until: claims.until };
}
module.exports = { HOUR, claimsFor, issueToken };
