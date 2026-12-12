'use strict';
// zzoom DB 게시용 합본 만들기 — 게시는 하지 않는다(사용자 승인 뒤 docs/advisor/rounds/01-laneD.md 5장 절차로).
// 사용: node rules/merge.js [AIroom 의 firestore.zzoom.rules 경로]
//   기본 경로: ../AIroom/firestore.zzoom.rules (zzoom-class 와 AIroom 이 같은 바탕화면 폴더에 있다고 봄)
// 결과: rules/out/firestore.zzoom.merged.rules
// 확인: 합본에서 class 블록을 빼면 원본과 한 글자도 다르지 않아야 한다(쭘 부분 보존). 다르면 오류로 끝난다.
const fs = require('fs');
const path = require('path');

const BEGIN = '    // >>> zzoom-class 블록 시작(rules/merge.js 가 넣음, 손으로 고치지 말 것)\n';
const END = '    // <<< zzoom-class 블록 끝\n';

function merge(original, classBlock) {
    if (original.includes('zzoom-class 블록 시작')) throw new Error('원본에 이미 class 블록이 있다. 원본(쭘 게시본)을 넣어야 한다.');
    if (!/rules_version\s*=\s*'2'/.test(original)) throw new Error("원본에 rules_version = '2' 가 없다.");
    // documents 블록의 닫는 괄호: 파일 끝의 '  }\n}' (documents 닫기 다음 service 닫기)
    const m = /\n  \}\s*\n\}\s*$/.exec(original);
    if (!m) throw new Error('원본 끝에서 documents 블록의 닫는 괄호를 찾지 못했다.');
    const at = m.index + 1;   // '  }' 앞(줄 시작)
    const block = BEGIN + classBlock.replace(/\s*$/, '\n') + END;
    return original.slice(0, at) + '\n' + block + original.slice(at);
}
function unmerge(merged) {
    const i = merged.indexOf('\n' + BEGIN), j = merged.indexOf(END);
    if (i < 0 || j < 0) throw new Error('합본에서 class 블록 표시를 찾지 못했다.');
    return merged.slice(0, i) + merged.slice(j + END.length);
}
// 괄호 균형만 보는 간단한 검사(문법 검사는 에뮬레이터로)
function balanced(s) {
    let d = 0;
    for (const ch of s.replace(/\/\/[^\n]*/g, '').replace(/'(?:[^'\\]|\\.)*'/g, "''")) {
        if (ch === '{') d++; else if (ch === '}') { d--; if (d < 0) return false; }
    }
    return d === 0;
}

function main() {
    const src = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'AIroom', 'firestore.zzoom.rules'));
    const original = fs.readFileSync(src, 'utf8').replace(/\r\n/g, '\n');
    const classBlock = fs.readFileSync(path.join(__dirname, 'firestore.class.rules'), 'utf8').replace(/\r\n/g, '\n');
    const merged = merge(original, classBlock);
    if (unmerge(merged) !== original) throw new Error('쭘 부분이 바뀌었다. 합본을 쓰지 않는다.');
    if (!balanced(merged)) throw new Error('합본의 중괄호가 맞지 않는다.');
    if (!merged.includes('match /zzoom_meetings/{mid}') || !merged.includes('match /class_rooms/{rid}')) throw new Error('쭘 또는 수업 블록이 빠졌다.');
    const outDir = path.join(__dirname, 'out');
    fs.mkdirSync(outDir, { recursive: true });
    const out = path.join(outDir, 'firestore.zzoom.merged.rules');
    fs.writeFileSync(out, merged);
    console.log(`합본 작성: ${out}\n원본: ${src}\n쭘 부분 보존 확인: 같음(${original.length}자)\n합본 ${merged.length}자`);
}
if (require.main === module) {
    try { main(); } catch (e) { console.error('실패: ' + e.message); process.exit(1); }
}
module.exports = { merge, unmerge, balanced, BEGIN, END };
