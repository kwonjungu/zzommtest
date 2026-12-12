'use strict';
// Storage 합본 규칙 게시(사용자 승인 뒤에만). 백암이, 쭘과 같은 버킷이라 게시본이 AIroom storage.rules 와 다르면 멈춘다. Firestore 는 건드리지 않는다.
// 사용: CLASS_GCP_TOKEN=<gcloud 접근 토큰> node rules/publish-storage.js [--publish | --rollback <ruleset id>]   기본은 확인만
const fs = require('fs');
const path = require('path');
const { merge, unmerge, balanced } = require('./merge-storage');
const T = process.env.CLASS_GCP_TOKEN, [, , flag, arg] = process.argv;
const P = 'airoom-ebce3', API = 'https://firebaserules.googleapis.com/v1';
const call = async (method, url, body) => {
    const r = await fetch(`${API}/${url}`, { method, headers: { Authorization: 'Bearer ' + T, 'x-goog-user-project': P, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json();
    if (!r.ok) throw new Error(`${method} ${url} ${r.status} ${JSON.stringify(j.error || j)}`);
    return j;
};
const lf = s => s.replace(/\r\n/g, '\n');
const strip = s => lf(s).split('\n').filter(l => !/^\s*\/\//.test(l)).map(l => l.trimEnd()).join('\n').trim();
// class 는 아무도 못 닿고, 백암이와 쭘의 기존 결과는 게시본과 같은지 본다
const B = '/b/x/o/';
const AUTHS = { none: null, ba: { uid: 'ba_x', token: { ba: 1, until: Date.now() + 1800000 } }, cp: { uid: 'cp_x', token: { cp: 1, until: Date.now() + 1800000 } }, zz: { uid: 'zz_x', token: { zz: 1, mid: 'mabcdefabcdef', role: 'host', until: Date.now() + 1800000 } }, cl: { uid: 'cl_x', token: { cl: 1, role: 'teacher', rid: 'rabcdefghijk1', until: Date.now() + 1800000 } } };
const PATHS = ['class/rabcdefghijk1/labcdefghijk1/aabcdefghijk1/p1.webp', 'docs/a.pdf', 'copy/docs/a.pdf', 'training-tracker/s3/a.pdf', 'zzoom/mabcdefabcdef/a/p1.webp', 'zzoom-vendor/a.js'];
async function outcomes(content) {
    const keys = [], cases = [];
    for (const [a, auth] of Object.entries(AUTHS)) for (const p of PATHS) for (const method of ['get', 'list', 'create', 'delete']) {
        keys.push(`${a} ${method} ${p}`);
        const meta = { name: p, size: 1000, contentType: 'application/pdf', timeCreated: new Date().toISOString() };
        cases.push({ expectation: 'ALLOW', request: { auth, method, path: B + p, time: new Date().toISOString(), resource: meta }, resource: meta });
    }
    const r = await call('POST', `projects/${P}:test`, { source: { files: [{ name: 'storage.rules', content }] }, testSuite: { testCases: cases } });
    const err = (r.issues || []).filter(i => i.severity === 'ERROR');
    if (err.length) throw new Error('규칙 문법 오류: ' + JSON.stringify(err));
    if ((r.testResults || []).length !== keys.length) throw new Error('시험 결과 수가 다르다');
    return new Map(keys.map((k, i) => [k, r.testResults[i].state === 'SUCCESS']));
}
(async () => {
    if (!T) throw new Error('CLASS_GCP_TOKEN 이 없습니다.');
    const rels = (await call('GET', `projects/${P}/releases?pageSize=100`)).releases.filter(r => r.name.includes('/firebase.storage/'));
    console.log('Storage 릴리스:', rels.map(r => `${r.name.split('/releases/')[1]} → ${r.rulesetName.split('/').pop()}`).join(', '));
    if (rels.length !== 1) throw new Error('Storage 릴리스가 하나가 아니라 멈춥니다.');
    const rel = rels[0], put = to => call('PATCH', rel.name, { release: { name: rel.name, rulesetName: to } });
    if (flag === '--rollback') { await put(`projects/${P}/rulesets/${arg}`); console.log('되돌림:', arg); return; }
    const live = lf((await call('GET', rel.rulesetName)).source.files[0].content);
    const out = path.join(__dirname, 'out'); fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, `storage.live.${rel.rulesetName.split('/').pop()}.rules`), live);
    if (live.includes('zzoom-class 블록 시작')) { console.log('이미 게시돼 있습니다.'); return; }
    const src = lf(fs.readFileSync(path.join(__dirname, '..', '..', 'AIroom', 'storage.rules'), 'utf8'));
    if (strip(live) !== strip(src)) { console.error('멈춤: 게시본이 AIroom storage.rules 와 다릅니다.'); process.exit(2); }
    const merged = merge(live, lf(fs.readFileSync(path.join(__dirname, 'storage.class.rules'), 'utf8')));   // 게시본에 바로 덧붙인다
    if (unmerge(merged) !== live || !balanced(merged)) throw new Error('합본 확인 실패');
    const a = await outcomes(live), b = await outcomes(merged);
    const open = [...b].filter(([k, v]) => k.includes(' class/') && v), changed = [...b].filter(([k, v]) => !k.includes(' class/') && v !== a.get(k));
    console.log('게시 전 class/ 에 닿던 경우', [...a].filter(([k, v]) => k.includes(' class/') && v).length, '→ 합본', open.length);
    console.log('백암이와 쭘 경로 허용', [...a].filter(([k, v]) => !k.includes(' class/') && v).length, '건, 결과가 바뀐 경우', changed.length);
    if (![...a].some(([k, v]) => k.startsWith('ba ') && v)) throw new Error('시험이 비었다: 백암이 허용이 하나도 없음');
    if (open.length || changed.length) { console.error('멈춤:', open, changed); process.exit(2); }
    if (flag !== '--publish') { console.log('확인만 했습니다(게시 안 함).'); return; }
    const rs = await call('POST', `projects/${P}/rulesets`, { source: { files: [{ name: 'storage.rules', content: merged }] } });
    await put(rs.name);
    const now = await call('GET', rel.name);
    console.log('게시 완료:', now.rulesetName === rs.name, rs.name.split('/').pop(), '\n되돌리기: --rollback', rel.rulesetName.split('/').pop());
})().catch(e => { console.error('실패:', e.message); process.exit(1); });
