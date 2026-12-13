'use strict';
// 구글 로그인(Firebase Auth)으로 받은 ID 토큰 검증 — 서비스 계정 없이 공개 인증서로(설계서 5-1).
// 공식 절차: https://firebase.google.com/docs/auth/admin/verify-id-tokens ("third-party JWT library")
// 확인: alg RS256, kid 가 인증서 목록에 있음, 서명, aud = 프로젝트 id, iss = securetoken, exp 미래, iat 와 auth_time 과거,
//       sub 있음, firebase.sign_in_provider = google.com(맞춤 토큰으로 받은 ID 토큰으로는 교사 API 를 못 부르게)
// 운영 검증은 Firebase Auth 사용자 상태와 validSince 를 매번 확인한다. 독립 JWT 시험에서만 testMode 로 이 조회를 생략한다.
const crypto = require('node:crypto');

const CERT_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const SKEW_SEC = 60;   // 시계 어긋남 허용

const b64json = s => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

function createGoogleVerifier({ projectId, fetchImpl = fetch, now = Date.now, certUrl = CERT_URL, lookupAuthUser, testMode = false, requireRevocation = !testMode } = {}) {
    if (requireRevocation && typeof lookupAuthUser !== 'function') {
        throw Object.assign(new Error('운영 토큰 검증에는 lookupAuthUser가 필요합니다.'), { code: 'auth_lookup_required' });
    }
    let cache = { at: 0, until: 0, keys: null };
    let lastForced = -Infinity;   // 모르는 kid 로 다시 받기는 60초에 한 번만(감사 F12: 가짜 kid 로 구글 호출을 늘리지 못하게)
    const REFETCH_GAP_MS = 60000;
    async function certs() {
        if (cache.keys && now() < cache.until) return cache.keys;
        const r = await fetchImpl(certUrl);
        if (!r.ok) throw Object.assign(new Error('구글 인증서를 받지 못했습니다.'), { status: 503, code: 'google_certs' });
        const body = await r.json();
        const cc = (r.headers && typeof r.headers.get === 'function' ? r.headers.get('cache-control') : '') || '';
        const m = /max-age=(\d+)/.exec(cc);
        const maxAge = m ? Number(m[1]) : 3600;
        const keys = {};
        for (const [kid, pem] of Object.entries(body || {})) {
            try { keys[kid] = crypto.createPublicKey(pem); } catch { /* 깨진 항목은 건너뜀 */ }
        }
        cache = { at: now(), until: now() + maxAge * 1000, keys };
        return keys;
    }
    const bad = (code, message) => Object.assign(new Error(message), { status: 401, code });
    const unavailable = () => Object.assign(new Error('로그인 상태를 확인할 수 없습니다. 잠시 뒤 다시 해 주세요.'), { status: 503, code: 'auth_lookup_unavailable' });

    function validSinceSeconds(value) {
        if (typeof value === 'number' && Number.isFinite(value)) return value > 1e12 ? value / 1000 : value;
        if (typeof value !== 'string' || !value.trim()) return null;
        const numeric = Number(value);
        if (Number.isFinite(numeric)) return numeric > 1e12 ? numeric / 1000 : numeric;
        const milliseconds = Date.parse(value);
        return Number.isFinite(milliseconds) ? milliseconds / 1000 : null;
    }

    async function verify(token) {
        if (!projectId) throw Object.assign(new Error('FIREBASE_PROJECT_ID 가 없습니다.'), { status: 503, code: 'no_project_id' });
        if (typeof token !== 'string' || token.length > 4096) throw bad('id_token_invalid', '로그인 정보가 올바르지 않습니다.');
        const parts = token.split('.');
        if (parts.length !== 3) throw bad('id_token_invalid', '로그인 정보가 올바르지 않습니다.');
        let head, pay;
        try { head = b64json(parts[0]); pay = b64json(parts[1]); } catch { throw bad('id_token_invalid', '로그인 정보가 올바르지 않습니다.'); }
        if (head.alg !== 'RS256') throw bad('id_token_alg', '로그인 정보의 서명 방식이 올바르지 않습니다.');
        let keys = await certs();
        let key = keys[head.kid];
        if (!key && now() - lastForced >= REFETCH_GAP_MS) {   // 구글이 열쇠를 막 바꿨을 수 있다: 60초에 한 번만 새로 받는다
            lastForced = now(); cache.until = 0; keys = await certs(); key = keys[head.kid];
        }
        if (!key) throw bad('id_token_kid', '로그인 정보의 열쇠를 찾을 수 없습니다.');
        const ok = crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), key, Buffer.from(parts[2], 'base64url'));
        if (!ok) throw bad('id_token_signature', '로그인 정보의 서명이 맞지 않습니다.');
        const t = Math.floor(now() / 1000);
        if (pay.aud !== projectId) throw bad('id_token_aud', '다른 앱의 로그인 정보입니다.');
        if (pay.iss !== `https://securetoken.google.com/${projectId}`) throw bad('id_token_iss', '로그인 정보의 발급처가 올바르지 않습니다.');
        if (!(typeof pay.exp === 'number' && pay.exp > t - SKEW_SEC)) throw bad('id_token_expired', '로그인이 만료됐습니다. 다시 로그인하세요.');
        if (!(typeof pay.iat === 'number' && pay.iat <= t + SKEW_SEC)) throw bad('id_token_iat', '로그인 정보의 시각이 올바르지 않습니다.');
        if (!(typeof pay.auth_time === 'number' && pay.auth_time <= t + SKEW_SEC)) throw bad('id_token_auth_time', '로그인 정보의 시각이 올바르지 않습니다.');
        if (typeof pay.sub !== 'string' || !pay.sub || pay.sub.length > 128) throw bad('id_token_sub', '로그인 정보에 사용자가 없습니다.');
        if (pay.firebase?.sign_in_provider !== 'google.com') throw bad('not_google', '구글 계정으로 로그인해야 합니다.');
        if (requireRevocation) {
            let authUser;
            try { authUser = await lookupAuthUser(pay.sub); }
            catch { throw unavailable(); }
            if (!authUser) throw bad('auth_user_missing', '로그인 계정을 찾을 수 없습니다.');
            if (authUser.disabled === true) throw bad('auth_user_disabled', '사용할 수 없는 로그인 계정입니다.');
            const validSince = validSinceSeconds(authUser.validSince ?? authUser.tokensValidAfterTime);
            if (validSince === null) throw unavailable();
            if (pay.auth_time < validSince) throw bad('id_token_revoked', '로그인이 만료됐습니다. 다시 로그인하세요.');
        }
        // 이름, 이메일, 사진 등 토큰의 프로필 필드는 결과나 로그에 포함하지 않는다.
        return { uid: pay.sub, exp: pay.exp };
    }
    return { verify, _cache: () => cache };
}

module.exports = { createGoogleVerifier, CERT_URL };
