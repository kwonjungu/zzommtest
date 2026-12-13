'use strict';
// 수업 자료 파일 저장(설계 MVP-CONTRACT, 아스트라 T03 D-T03-2).
// 공유 버킷(백암이, 쭘과 같은 버킷)의 class/ 아래만 쓴다. 클라이언트는 직접 읽고 쓰지 않고 서버만 이 모듈로 다룬다.
// gcp.js 는 고치지 않고 그 signJwt 만 빌려 이 모듈 안에서 저장소 전용 토큰(devstorage.read_write)을 따로 받는다.
//
// interface Storage {
//   put(path, buf, contentType)  → 덮어쓰기 없는 쓰기를 바라면 호출하는 쪽이 새 경로를 쓴다
//   get(path)                    → Buffer | null
//   remove(path)                 → 없어도 성공
//   list(prefix, {pageToken, max}) → {items:[{name,size,contentType}], next}
//   removePrefix(prefix)         → 지운 개수
// }
const { signJwt } = require('./gcp');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/devstorage.read_write';
const PREFIX = 'class/';

function assertClassPath(p) {
    const s = String(p || '');
    // class/ 밖(백암이, 쭘 파일)은 절대 건드리지 않는다. 상대 경로 조각도 막는다
    if (!s.startsWith(PREFIX) || s.includes('..') || s.includes('//') || /[\\\0]/.test(s)) {
        throw Object.assign(new Error('class/ 밖의 저장 경로입니다: ' + s.slice(0, 80)), { status: 500, code: 'bad_storage_path' });
    }
    return s;
}

function createGcsStorage({ serviceAccount: sa, bucket, fetchImpl = fetch, now = Date.now }) {
    if (!sa?.client_email || !sa?.private_key || !bucket) throw Object.assign(new Error('저장소 설정이 없습니다.'), { status: 503, code: 'storage_config' });
    const O = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o`;
    const UP = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(bucket)}/o`;
    let cached = null;
    async function token() {
        if (cached && cached.exp > now() + 60000) return cached.token;
        const iat = Math.floor(now() / 1000);
        const assertion = signJwt({ iss: sa.client_email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 }, sa.private_key);
        const r = await fetchImpl(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.access_token) throw Object.assign(new Error('저장소 토큰 발급 실패'), { status: 503, code: 'storage_auth' });
        cached = { token: j.access_token, exp: now() + (j.expires_in || 3600) * 1000 };
        return cached.token;
    }
    async function call(method, url, { body, headers = {}, ok = [] } = {}) {
        const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 20000);
        let r;
        try { r = await fetchImpl(url, { method, headers: { Authorization: 'Bearer ' + await token(), ...headers }, body, signal: ac.signal }); }
        catch { throw Object.assign(new Error('저장소 연결 실패'), { status: 503, code: 'storage_unavailable' }); }
        finally { clearTimeout(t); }
        if (!r.ok && !ok.includes(r.status)) {
            // 원문(경로, 버킷 이름)을 바깥에 내보내지 않는다
            throw Object.assign(new Error(`저장소 ${method} 실패(${r.status})`), { status: r.status === 429 || r.status >= 500 ? 503 : 502, code: 'storage_error' });
        }
        return r;
    }
    return {
        async put(path, buf, contentType) {
            const p = assertClassPath(path);
            const q = new URLSearchParams({ uploadType: 'media', name: p });
            await call('POST', `${UP}?${q}`, { body: buf, headers: { 'Content-Type': contentType || 'application/octet-stream', 'Cache-Control': 'private, no-store' } });
        },
        async get(path) {
            const p = assertClassPath(path);
            const r = await call('GET', `${O}/${encodeURIComponent(p)}?alt=media`, { ok: [404] });
            if (r.status === 404) return null;
            return Buffer.from(await r.arrayBuffer());
        },
        async remove(path) {
            const p = assertClassPath(path);
            await call('DELETE', `${O}/${encodeURIComponent(p)}`, { ok: [404] });
        },
        // 같은 버킷 안 사본(내려받지 않는다). 원본이 없으면 false
        async copy(from, to) {
            const a = assertClassPath(from), b = assertClassPath(to);
            const r = await call('POST', `${O}/${encodeURIComponent(a)}/copyTo/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(b)}`, { ok: [404] });
            return r.status !== 404;
        },
        async list(prefix, { pageToken, max = 500 } = {}) {
            const p = assertClassPath(prefix);
            const q = new URLSearchParams({ prefix: p, maxResults: String(max), fields: 'items(name,size,contentType),nextPageToken' });
            if (pageToken) q.set('pageToken', pageToken);
            const j = await (await call('GET', `${O}?${q}`)).json();
            return { items: (j.items || []).map(i => ({ name: i.name, size: Number(i.size), contentType: i.contentType || '' })), next: j.nextPageToken || null };
        },
        async removePrefix(prefix) { return removePrefix(this, prefix); }
    };
}

// 접두사 아래를 모두 지운다(정리 작업, 반 삭제, 교사 탈퇴). 어느 구현이든 같은 방식
async function removePrefix(storage, prefix) {
    assertClassPath(prefix);
    let n = 0, next = null;
    do {
        const page = await storage.list(prefix, { pageToken: next, max: 500 });
        for (const it of page.items) { await storage.remove(it.name); n++; }
        next = page.next;
    } while (next);
    return n;
}

// env FIREBASE_SERVICE_ACCOUNT(JSON 또는 base64 JSON)가 있을 때만. 없으면 null(라우터가 503)
function createStorageFromEnv(env = process.env) {
    const raw = env.FIREBASE_SERVICE_ACCOUNT;
    if (!raw) return null;
    let impl = null;
    const load = () => {
        if (impl) return impl;
        let sa;
        try { sa = JSON.parse(raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8')); }
        catch { throw Object.assign(new Error('FIREBASE_SERVICE_ACCOUNT 를 읽을 수 없습니다.'), { status: 503, code: 'storage_config' }); }
        impl = createGcsStorage({ serviceAccount: sa, bucket: env.FIREBASE_STORAGE_BUCKET || `${sa.project_id}.appspot.com` });
        return impl;
    };
    return {
        put: (...a) => load().put(...a),
        get: (...a) => load().get(...a),
        remove: (...a) => load().remove(...a),
        copy: (...a) => load().copy(...a),
        list: (...a) => load().list(...a),
        removePrefix(prefix) { return removePrefix(this, prefix); }
    };
}

module.exports = { createGcsStorage, createStorageFromEnv, assertClassPath, removePrefix, PREFIX };
