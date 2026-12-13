'use strict';
// zzoom DB 에 합본 규칙을 게시한다(사용자 승인 뒤에만). Rules REST API 로 새 ruleset 을 만들고 release cloud.firestore/zzoom 만 바꾼다.
// kwon DB 와 Storage 는 건드리지 않는다.
// 사용: node rules/publish.js <gcloud 접근 토큰> [--dry]   되돌리기: node rules/publish.js <토큰> --rollback <ruleset id>
const fs = require('fs');
const path = require('path');
const [, , T, flag, arg] = process.argv;
const P = 'airoom-ebce3', REL = `projects/${P}/releases/cloud.firestore/zzoom`;
const API = 'https://firebaserules.googleapis.com/v1';
const H = { Authorization: 'Bearer ' + T, 'x-goog-user-project': P, 'Content-Type': 'application/json' };
const call = async (method, url, body) => {
    const r = await fetch(url, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json();
    if (!r.ok) throw new Error(`${method} ${url} ${r.status} ${JSON.stringify(j.error || j)}`);
    return j;
};
const strip = s => s.split(/\r?\n/).filter(l => !/^\s*\/\//.test(l)).map(l => l.trimEnd()).join('\n').trim();
(async () => {
    const rel = await call('GET', `${API}/${REL}`);
    console.log('지금 판:', rel.rulesetName);
    if (flag === '--rollback') {
        const to = `projects/${P}/rulesets/${arg}`;
        await call('PATCH', `${API}/${REL}`, { release: { name: REL, rulesetName: to } });
        console.log('되돌림:', to); return;
    }
    const live = (await call('GET', `${API}/${rel.rulesetName}`)).source.files[0].content;
    const src = fs.readFileSync('C:/Users/권준구/Desktop/AIroom/firestore.zzoom.rules', 'utf8');
    if (strip(live) !== strip(src)) { console.error('멈춤: 운영 규칙이 AIroom firestore.zzoom.rules 와 다릅니다.'); process.exit(2); }
    const merged = fs.readFileSync(path.join(__dirname, 'out', 'firestore.zzoom.merged.rules'), 'utf8');
    if (!merged.includes(strip(src).split('\n')[0])) { console.error('멈춤: 합본에 쭘 규칙이 없습니다.'); process.exit(2); }
    if (flag === '--dry') { console.log('확인만 했습니다(게시 안 함). 합본', merged.length, '자'); return; }
    const rs = await call('POST', `${API}/projects/${P}/rulesets`, { source: { files: [{ name: 'firestore.rules', content: merged }] } });
    console.log('새 ruleset:', rs.name);
    await call('PATCH', `${API}/${REL}`, { release: { name: REL, rulesetName: rs.name } });
    console.log('게시 완료. 되돌리기: node rules/publish.js <토큰> --rollback', rel.rulesetName.split('/').pop());
})().catch(e => { console.error('실패:', e.message); process.exit(1); });
