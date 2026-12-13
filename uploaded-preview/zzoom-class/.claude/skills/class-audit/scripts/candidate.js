'use strict';
// 감사 후보 고정: 기준 커밋 + 바뀐 파일(추적 수정분과 미추적 파일) 내용의 해시. 커밋하지 않아도 후보를 식별한다(D-A01-3).
// 보고서(docs/advisor/rounds/, docs/advisor/shots/, _workspace/)만 바뀐 것은 새 후보로 보지 않는다.
// 사용: node .claude/skills/class-audit/scripts/candidate.js [--json]
const { execSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const sh = c => execSync(c, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
const IGNORE = /^(docs\/advisor\/rounds\/|docs\/advisor\/shots\/|_workspace\/|docs\/reports\/)/;
const base = sh('git rev-parse HEAD');
const changed = sh('git status --porcelain=v1 -uall').split('\n').filter(Boolean)
    .map(l => l.slice(3).replace(/^"|"$/g, '')).filter(f => !IGNORE.test(f)).sort();
const h = crypto.createHash('sha256').update(base + '\n');
const files = [];
for (const f of changed) {
    let body = '';
    try { body = fs.existsSync(f) && fs.statSync(f).isFile() ? fs.readFileSync(f) : '<deleted>'; } catch { body = '<unreadable>'; }
    const fh = crypto.createHash('sha256').update(body).digest('hex').slice(0, 12);
    files.push({ file: f, sha: fh });
    h.update(f + ':' + fh + '\n');
}
const id = h.digest('hex').slice(0, 16);
const out = { candidate: id, base, changedFiles: files.length, files };
console.log(process.argv.includes('--json') ? JSON.stringify(out, null, 2) : `후보 ${id} (기준 ${base.slice(0, 7)}, 바뀐 파일 ${files.length}개)`);
