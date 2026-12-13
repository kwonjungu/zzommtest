'use strict';
// 시험용 auth: 헤더를 그대로 믿는다. 실제 auth(lib/auth.js)와 같은 모양.
//   X-Test-Teacher: <uid>
//   X-Test-Student: <rid>:<no>:<sid>:<ver>
function createFakeAuth({ fb }) {
    const deny = (res, status, code) => res.status(status).json({ error: code, message: code });
    return {
        teacher: () => (req, res, next) => {
            const uid = req.get('X-Test-Teacher');
            if (!uid) return deny(res, 401, 'login_required');
            req.teacher = { uid }; next();
        },
        ownRoom: () => async (req, res, next) => {
            try {
                const room = await fb.get(`class_rooms/${req.params.rid}`);
                if (!room) return deny(res, 404, 'not_found');
                if (!req.teacher || room.owner !== req.teacher.uid) return deny(res, 403, 'not_owner');
                req.room = room; next();
            } catch (e) { next(e); }
        },
        student: () => (req, res, next) => {
            const h = req.get('X-Test-Student');
            if (!h) return deny(res, 401, 'pass_required');
            const [rid, no, sid, ver] = h.split(':');
            req.student = { rid, no: Number(no), sid, ver: Number(ver) }; next();
        }
    };
}
module.exports = { createFakeAuth };
