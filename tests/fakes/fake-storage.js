'use strict';
// 시험용 메모리 저장소(lib/shared/storage.js 와 같은 모양). class/ 밖 경로는 진짜와 똑같이 거절한다.
const { assertClassPath, removePrefix } = require('../../lib/shared/storage');

function createFakeStorage() {
    const objects = new Map();   // path → { buf, contentType }
    const calls = { put: 0, get: 0, remove: 0, list: 0 };
    let down = false;
    const fail = () => { throw Object.assign(new Error('저장소 연결 실패'), { status: 503, code: 'storage_unavailable' }); };
    const api = {
        objects, calls,
        setDown(v) { down = v; },
        async put(path, buf, contentType) { calls.put++; if (down) fail(); objects.set(assertClassPath(path), { buf: Buffer.from(buf), contentType }); },
        async get(path) { calls.get++; if (down) fail(); const o = objects.get(assertClassPath(path)); return o ? Buffer.from(o.buf) : null; },
        async copy(from, to) { if (down) fail(); const o = objects.get(assertClassPath(from)); if (o) objects.set(assertClassPath(to), o); return !!o; },
        async remove(path) { calls.remove++; if (down) fail(); objects.delete(assertClassPath(path)); },
        async list(prefix, { pageToken, max = 500 } = {}) {
            calls.list++; if (down) fail();
            const all = [...objects.keys()].filter(k => k.startsWith(assertClassPath(prefix))).sort();
            const start = pageToken ? Number(pageToken) : 0;
            const items = all.slice(start, start + max).map(name => ({ name, size: objects.get(name).buf.length, contentType: objects.get(name).contentType }));
            return { items, next: start + max < all.length ? String(start + max) : null };
        },
        removePrefix(prefix) { return removePrefix(api, prefix); }
    };
    return api;
}

module.exports = { createFakeStorage };
