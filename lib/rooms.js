'use strict';
// 교사 동의, 반 만들기, 학생 개인 코드, 입장, 좌석 관리(설계서 5-1, 5-2, 5-3, 6장, 10장). 작업 줄 B.
//
//   POST   /teacher/session                      구글 로그인 교사: 동의 여부와 내 반 목록
//   POST   /teacher/consent  {ver, name}         개인정보 수집 동의 기록(판 번호, 시각, 화면 이름)
//   DELETE /teacher                              탈퇴: 내 반(반, 권한 문서, 좌석)과 코드 색인, 동의 기록 지움
//   GET    /rooms                                내 반 목록
//   POST   /rooms            {name, seats}       반 만들기. 학생 코드 원문은 이 응답에서 한 번만
//   POST   /rooms/:rid/teacher                   그 반의 교사 반 토큰
//   POST   /rooms/:rid/seats/:no/reissue         코드 새로 뽑기(ver 올림, sid 그대로, 막힘 없음)
//   POST   /rooms/:rid/seats/:no/reassign        번호 넘기기(ver 올림, sid 새로, 별명 지움)
//   POST   /rooms/:rid/seats/:no/kick            바로 내보내기(ver 올림, 그 코드 24시간 막음)
//   POST   /rooms/:rid/seats/:no/unblock         막힘 일찍 풀기
//   POST   /join             {code, nick?}       학생 입장(개인 코드), 출입증과 반 토큰(진행 수업이 있으면 수업 토큰)
//   POST   /refresh                              학생 토큰 새로 받기(X-Class-Pass)
//
// 권한 문서 class_rooms/{rid}/access/now: 이 모듈은 seats 만 트랜잭션으로 바꾼다. liveLid 는 수업 모듈(줄 C) 몫.
const express = require('express');
const U = require('./shared/util');
const { K, incrEx } = require('./shared/redis');
const { claimsFor, issueToken } = require('./shared/tokens');
const { wrap, accessPath } = require('./auth');

const CONSENT_VER = 1;            // 동의 문구 판 번호. 문구가 바뀌면 올린다(다음 로그인 때 다시 받음)
const MAX_STUDENTS = 30;          // 교사 계정당 학생 칸 합계(사용자 결정)
const BLOCK_MS = 24 * 3600000;    // 퇴장 막힘 24시간(사용자 결정)
const RATE = { joinGoodIpPerMin: 400, joinBadIpPerMin: 30, joinDevicePerMin: 10, teacherPerMin: 60 };
const NAME_MAX = 30, NICK_MAX = 10, TEACHER_NAME_MAX = 20;

const roomPath = rid => `class_rooms/${rid}`;
const seatPath = (rid, no) => `class_rooms/${rid}/seats/${no}`;
const teacherPath = uid => `class_teachers/${uid}`;
// 반의 번호별 코드 HMAC(탈퇴, 코드 새로 뽑기 때 옛 색인을 지우려고). 키 이름은 shared/redis K 에 없어 여기서 만든다(보고에 적음).
const roomCodesKey = rid => K.roomCodes(rid);

// 학년도 끝(한국 시각 2월 말 23:59:59)까지 남은 초. 3월부터 다음 해 2월까지를 한 학년도로 본다.
function schoolYearEnd(nowMs) {
    const k = new Date(nowMs + 9 * 3600000);
    const y = k.getUTCMonth() >= 2 ? k.getUTCFullYear() + 1 : k.getUTCFullYear();
    return Date.UTC(y, 2, 1) - 9 * 3600000 - 1000;   // 3월 1일 0시(KST) 1초 전
}
const clientIp = req => String(req.get('X-Forwarded-For') || '').split(',')[0].trim() || req.ip || 'unknown';

function createRouter({ fb, redis, auth, now = Date.now, env = process.env }) {
    const router = express.Router();
    router.use(express.json({ limit: '256kb' }));
    const secret = env.CLASS_CODE_SECRET;
    const codeHash = code => {
        U.check(secret, 503, 'no_code_secret', '서버 설정(CLASS_CODE_SECRET)이 없습니다.');
        return U.hmac(secret, 'code:' + code);
    };
    const needFb = (req, res, next) => fb ? next() : res.status(503).json({ error: 'no_firebase', message: '데이터베이스 연결이 아직 없습니다.' });
    router.use(needFb);
    const minute = () => Math.floor(now() / 60000);
    const retryAfter = () => Math.max(1, Math.ceil((60000 - (now() % 60000)) / 1000));
    async function rateMin(id, bucket, max, res) {
        const n = await incrEx(redis, K.rl(id, bucket, minute()), 61);
        if (n > max) { res.set('Retry-After', String(retryAfter())); U.fail(429, 'rate_limited', '요청이 너무 많아요. 잠시 뒤에 다시 해요.', { retryAfter: retryAfter() }); }
    }

    // 코드를 새로 만들어 색인에 넣는다(겹치면 다시 뽑기). 원문은 돌려줄 뿐 저장하지 않는다.
    async function mintCode(rid, no) {
        for (let i = 0; i < 8; i++) {
            const code = U.newCode();
            const h = codeHash(code);
            const ok = await redis.set(K.code(h), JSON.stringify({ rid, no }), { nx: true, ex: Math.ceil((schoolYearEnd(now()) - now()) / 1000) + 86400 });
            if (ok) { await redis.hset(roomCodesKey(rid), { [String(no)]: h }); return code; }
        }
        U.fail(503, 'code_collision', '코드를 만들지 못했어요. 다시 해 주세요.');
    }
    async function dropCode(rid, no) {
        const h = await redis.hget(roomCodesKey(rid), String(no));
        if (h) await redis.del(K.code(String(h)));
    }
    async function myRooms(uid) {
        const rs = await fb.query('class_rooms', { where: [['owner', '==', uid]] });
        return rs.map(d => ({ rid: d.id, name: d.data.name, seats: d.data.seats, createdAt: d.data.createdAt, settings: d.data.settings || {} }))
            .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    }

    // ---- 교사 ----
    router.post('/teacher/session', auth.teacher(), wrap(async (req, res) => {
        const t = await fb.get(teacherPath(req.teacher.uid));
        const consented = !!t && t.consentVer === CONSENT_VER;
        if (t) await fb.update(teacherPath(req.teacher.uid), { lastLoginAt: now() });
        res.json({ consentVer: CONSENT_VER, consented, name: t?.name || '', rooms: consented ? await myRooms(req.teacher.uid) : [], maxStudents: MAX_STUDENTS });
    }));
    router.post('/teacher/consent', auth.teacher(), wrap(async (req, res) => {
        const b = req.body || {};
        U.check(b.ver === CONSENT_VER, 409, 'consent_outdated', '동의 내용이 바뀌었어요. 화면을 새로 고친 뒤 다시 동의해 주세요.', { consentVer: CONSENT_VER });
        U.check(b.agree === true, 400, 'consent_required', '동의해야 반을 만들 수 있어요.');
        const name = U.str(b.name, TEACHER_NAME_MAX);
        U.check(name, 400, 'name_required', '화면에 보일 이름을 적어 주세요.');
        const old = await fb.get(teacherPath(req.teacher.uid));
        await fb.set(teacherPath(req.teacher.uid), { name, consentVer: CONSENT_VER, consentAt: now(), lastLoginAt: now(), createdAt: old?.createdAt || now() });
        res.json({ ok: true, consentVer: CONSENT_VER, name });
    }));
    router.delete('/teacher', auth.teacher(), wrap(async (req, res) => {
        const uid = req.teacher.uid;
        const rooms = await myRooms(uid);
        for (const r of rooms) {
            const codes = (await redis.hgetall(roomCodesKey(r.rid))) || {};
            for (const h of Object.values(codes)) await redis.del(K.code(String(h)));
            await redis.del(roomCodesKey(r.rid));
            for (let no = 1; no <= (r.seats || 0); no++) { await fb.delete(seatPath(r.rid, no)); await redis.del(K.block(r.rid, no)); }
            await fb.delete(accessPath(r.rid));
            await fb.delete(roomPath(r.rid));
        }
        await fb.delete(teacherPath(uid));
        // Firebase 인증 기록(구글 계정 이메일 등) 지우기와 수업 자료(class_lessons) 정리는 이 모듈 밖: 보고서 참고
        res.json({ ok: true, rooms: rooms.length });
    }));

    async function requireConsent(uid) {
        const t = await fb.get(teacherPath(uid));
        U.check(t && t.consentVer === CONSENT_VER, 403, 'consent_required', '개인정보 수집에 동의해야 반을 만들 수 있어요.', { consentVer: CONSENT_VER });
        return t;
    }

    router.get('/rooms', auth.teacher(), wrap(async (req, res) => {
        await requireConsent(req.teacher.uid);
        res.json({ rooms: await myRooms(req.teacher.uid) });
    }));

    router.post('/rooms', auth.teacher(), wrap(async (req, res) => {
        const uid = req.teacher.uid, b = req.body || {};
        await rateMin(uid, 'teacher', RATE.teacherPerMin, res);
        await requireConsent(uid);
        const name = U.str(b.name, NAME_MAX);
        U.check(name, 400, 'name_required', '반 이름을 적어 주세요.');
        const seats = Number(b.seats);
        U.check(Number.isInteger(seats) && seats >= 1 && seats <= MAX_STUDENTS, 400, 'seats_range', `학생 수는 1명부터 ${MAX_STUDENTS}명까지예요.`);
        const used = (await myRooms(uid)).reduce((s, r) => s + (r.seats || 0), 0);
        U.check(used + seats <= MAX_STUDENTS, 409, 'student_limit', `학생은 선생님 한 분당 모두 ${MAX_STUDENTS}명까지예요. 지금 ${used}명이 있어요.`, { used, max: MAX_STUDENTS });
        const rid = U.newRid(), t = now();
        const accSeats = {};
        for (let no = 1; no <= seats; no++) accSeats[String(no)] = { ver: 1, sid: U.newSid() };
        await fb.set(roomPath(rid), { name, owner: uid, seats, settings: { personalDevices: false }, createdAt: t });
        await fb.set(accessPath(rid), { liveLid: '', seats: accSeats });
        await fb.batch(Array.from({ length: seats }, (_, i) => ({ op: 'set', path: seatPath(rid, i + 1), data: { nick: '', lastJoinAt: 0, blockedUntil: 0 } })));
        const codes = [];
        for (let no = 1; no <= seats; no++) codes.push({ no, code: U.showCode(await mintCode(rid, no)) });
        res.status(201).json({ room: { rid, name, seats, settings: { personalDevices: false }, createdAt: t }, codes, note: '코드는 지금 한 번만 보여요. 인쇄해 나눠 주세요.' });
    }));

    router.post('/rooms/:rid/teacher', auth.teacher(), auth.ownRoom(), wrap(async (req, res) => {
        const claims = claimsFor({ role: 'teacher', rid: req.room.rid, now: now() });
        res.json(await issueToken(fb, claims));
    }));

    // 좌석 바꾸기: 권한 문서의 그 번호를 트랜잭션으로(liveLid 는 건드리지 않음)
    async function bumpSeat(rid, no, { newSid = false } = {}) {
        return fb.runTransaction(async tx => {
            const acc = await tx.get(accessPath(rid));
            U.check(acc && acc.seats && acc.seats[String(no)], 404, 'seat_not_found', '그 번호가 없어요.');
            const cur = acc.seats[String(no)];
            const next = { ver: (cur.ver || 0) + 1, sid: newSid ? U.newSid() : cur.sid };
            tx.update(accessPath(rid), { seats: { ...acc.seats, [String(no)]: next } });
            return next;
        });
    }
    const seatParam = req => {
        const no = Number(req.params.no);
        U.check(Number.isInteger(no) && no >= 1 && no <= (req.room.seats || 0), 404, 'seat_not_found', '그 번호가 없어요.');
        return no;
    };
    router.post('/rooms/:rid/seats/:no/reissue', auth.teacher(), auth.ownRoom(), wrap(async (req, res) => {
        const rid = req.room.rid, no = seatParam(req);
        const s = await bumpSeat(rid, no);
        await dropCode(rid, no);
        const code = await mintCode(rid, no);
        res.json({ no, code: U.showCode(code), ver: s.ver });
    }));
    router.post('/rooms/:rid/seats/:no/reassign', auth.teacher(), auth.ownRoom(), wrap(async (req, res) => {
        const rid = req.room.rid, no = seatParam(req);
        const s = await bumpSeat(rid, no, { newSid: true });
        await dropCode(rid, no);
        await redis.del(K.block(rid, no));
        const code = await mintCode(rid, no);
        await fb.set(seatPath(rid, no), { nick: '', lastJoinAt: 0, blockedUntil: 0 });
        res.json({ no, code: U.showCode(code), ver: s.ver });
    }));
    router.post('/rooms/:rid/seats/:no/kick', auth.teacher(), auth.ownRoom(), wrap(async (req, res) => {
        const rid = req.room.rid, no = seatParam(req);
        const until = now() + BLOCK_MS;
        await redis.set(K.block(rid, no), JSON.stringify({ until }), { ex: Math.ceil(BLOCK_MS / 1000) });
        const s = await bumpSeat(rid, no);   // ver 이 오르면 옛 출입증과 토큰의 읽기와 쓰기가 막힌다
        await fb.update(seatPath(rid, no), { blockedUntil: until });
        res.json({ no, blockedUntil: until, ver: s.ver });
    }));
    router.post('/rooms/:rid/seats/:no/unblock', auth.teacher(), auth.ownRoom(), wrap(async (req, res) => {
        const rid = req.room.rid, no = seatParam(req);
        await redis.del(K.block(rid, no));
        await fb.update(seatPath(rid, no), { blockedUntil: 0 });
        res.json({ no, blockedUntil: 0 });
    }));

    // ---- 학생 ----
    async function tokensFor(rid, no, sid, ver, liveLid) {
        const room = issueToken(fb, claimsFor({ role: 'student', rid, no, sid, ver, now: now() }));
        let lesson = null;
        if (liveLid) {
            const l = await fb.get(`class_lessons/${liveLid}`);
            if (l && l.status !== 'ended' && Number(l.closeAt) > now()) {
                lesson = { lid: liveLid, ...(await issueToken(fb, claimsFor({ role: 'student', rid, no, sid, ver, lid: liveLid, lessonCloseAt: Number(l.closeAt), now: now() }))) };
            }
        }
        return { room: await room, lesson };
    }

    router.post('/join', wrap(async (req, res) => {
        const b = req.body || {};
        const ip = U.sha256('ip:' + clientIp(req)).slice(0, 24);
        const dev = U.str(req.get('X-Device-Id') || '', 64);
        // 틀린 코드를 이미 많이 넣은 IP 는 코드를 보기 전에 막는다
        const bad = Number(await redis.get(K.rl(ip, 'joinbad', minute())) || 0);
        if (bad >= RATE.joinBadIpPerMin) { res.set('Retry-After', String(retryAfter())); U.fail(429, 'rate_limited', '코드를 너무 많이 틀렸어요. 잠시 뒤에 다시 해요.', { retryAfter: retryAfter() }); }
        if (dev) await rateMin(U.sha256('dev:' + dev).slice(0, 24), 'joindev', RATE.joinDevicePerMin, res);
        const code = U.normCode(b.code);
        const found = U.CODE_RE.test(code) ? U.parseJson(await redis.get(K.code(codeHash(code)))) : null;
        if (!found) {
            await incrEx(redis, K.rl(ip, 'joinbad', minute()), 61);
            U.fail(404, 'code_wrong', '코드를 다시 확인해요.');
        }
        await rateMin(ip, 'joingood', RATE.joinGoodIpPerMin, res);
        const { rid, no } = found;
        const blocked = U.parseJson(await redis.get(K.block(rid, no)));
        const until = blocked ? Number(blocked.until || 0) : 0;
        U.check(!(until > now()), 403, 'blocked', '선생님이 수업에서 내보냈어요. 정해진 시각 뒤에 다시 들어올 수 있어요.', { until });
        const room = await fb.get(roomPath(rid));
        U.check(room, 404, 'code_wrong', '코드를 다시 확인해요.');
        const acc = await fb.get(accessPath(rid));
        const seat = acc?.seats?.[String(no)];
        U.check(seat, 404, 'code_wrong', '코드를 다시 확인해요.');
        const seatDoc = (await fb.get(seatPath(rid, no))) || {};
        let nick = seatDoc.nick || '';
        if (!nick) {
            nick = U.str(b.nick, NICK_MAX);
            U.check(nick, 409, 'nick_required', '처음이에요. 별명을 적어 주세요(10자까지).', { no });
        }
        await fb.set(seatPath(rid, no), { ...seatDoc, nick, lastJoinAt: now(), blockedUntil: 0 });
        const pass = U.rand(24);
        const exp = schoolYearEnd(now());
        await redis.set(K.pt(U.sha256(pass)), JSON.stringify({ rid, no, sid: seat.sid, ver: seat.ver, at: now() }), { ex: Math.max(60, Math.ceil((exp - now()) / 1000)) });
        const tokens = await tokensFor(rid, no, seat.sid, seat.ver, acc.liveLid);
        res.json({
            pass, rid, no, nick, roomName: room.name,
            personalDevices: !!room.settings?.personalDevices,   // false 면 화면은 출입증을 sessionStorage 에만 둔다(공용 기기)
            token: tokens.room, lesson: tokens.lesson
        });
    }));

    router.post('/refresh', wrap(async (req, res) => {
        const s = await auth.checkPass(String(req.get('X-Class-Pass') || ''));
        const tokens = await tokensFor(s.rid, s.no, s.sid, s.ver, s.access?.liveLid);
        res.json({ rid: s.rid, no: s.no, token: tokens.room, lesson: tokens.lesson });
    }));

    return router;
}

module.exports = { createRouter, CONSENT_VER, MAX_STUDENTS, BLOCK_MS, RATE, schoolYearEnd, roomCodesKey };
