'use strict';
// 저장 어댑터 — AIroom lib/zzoom/fb.js 와 같은 모양(인터페이스 설명은 그 파일 참고). DB 는 쭘과 같은 zzoom(서울).
// 수업 앱은 class_ 모음만 만진다. zzoom_ 모음은 읽지도 쓰지도 않는다.
function createFbFromEnv(env = process.env, { createGcpImpl } = {}) {
    const raw = env.FIREBASE_SERVICE_ACCOUNT;
    if (!raw) return null;
    let impl = null;
    const load = () => {
        if (impl) return impl;
        let sa;
        try { sa = JSON.parse(raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8')); }
        catch { throw Object.assign(new Error('FIREBASE_SERVICE_ACCOUNT 를 읽을 수 없습니다.'), { status: 503, code: 'firebase_config' }); }
        const createGcp = createGcpImpl || require('./gcp').createGcp;
        impl = createGcp({ serviceAccount: sa, databaseId: 'zzoom', bucket: env.FIREBASE_STORAGE_BUCKET || `${sa.project_id}.appspot.com` });
        return impl;
    };
    const call = name => (...a) => load()[name](...a);
    return {
        get: call('get'), set: call('set'), update: call('update'), delete: call('delete'),
        list: call('list'), query: call('query'), batch: call('batch'), runTransaction: call('runTransaction'),
        createCustomToken: call('createCustomToken'),
        getAuthUser: call('getAuthUser'),
        scoped: d => load().scoped(d),
        storage: { list: (...a) => load().storage.list(...a), meta: (...a) => load().storage.meta(...a), remove: (...a) => load().storage.remove(...a), head: (...a) => load().storage.head(...a) }
    };
}
module.exports = { createFbFromEnv };
