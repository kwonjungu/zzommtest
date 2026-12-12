'use strict';
// Storage 게시용 합본 만들기 — 게시는 하지 않는다(사용자 승인 뒤, rules/storage.class.patch.md 3장 절차).
// 사용: node rules/merge-storage.js [AIroom 의 storage.rules 경로]   기본: ../AIroom/storage.rules
// 결과: rules/out/storage.merged.rules
// 바꾸는 것 두 가지뿐: ① notZz 에 class 제외 한 줄 ② class/ 를 모두 막는 블록(rules/storage.class.rules)을 service 끝 앞에 넣기.
// 확인: 합본에서 두 변경을 되돌리면 원본과 한 글자도 다르지 않아야 한다(백암이, 쭘 부분 보존). 다르면 오류로 끝난다.
const fs = require('fs');
const path = require('path');

const NOTZZ_OLD = "      return top != 'zzoom' && top != 'zzoom-vendor';\n";
const NOTZZ_NEW = "      return top != 'zzoom' && top != 'zzoom-vendor' && top != 'class';\n";
const BEGIN = '    // >>> zzoom-class 블록 시작(rules/merge-storage.js 가 넣음, 손으로 고치지 말 것)\n';
const END = '    // <<< zzoom-class 블록 끝\n';

function merge(original, classBlock) {
    if (original.includes('zzoom-class 블록 시작')) throw new Error('원본에 이미 class 블록이 있다. 원본(게시본)을 넣어야 한다.');
    if (!/rules_version\s*=\s*'2'/.test(original)) throw new Error("원본에 rules_version = '2' 가 없다.");
    const n = original.split(NOTZZ_OLD).length - 1;
    if (n !== 1) throw new Error(`원본에서 notZz 본문을 정확히 한 번 찾아야 하는데 ${n}번 찾았다.`);
    let s = original.replace(NOTZZ_OLD, NOTZZ_NEW);
    // service 블록 끝: 파일 끝의 '  }\n}' (match /b/{bucket}/o 닫기 다음 service 닫기)
    const m = /\n  \}\s*\n\}\s*$/.exec(s);
    if (!m) throw new Error('원본 끝에서 match /b/{bucket}/o 블록의 닫는 괄호를 찾지 못했다.');
    const at = m.index + 1;
    const block = BEGIN + classBlock.replace(/\s*$/, '\n') + END;
    return s.slice(0, at) + '\n' + block + s.slice(at);
}
function unmerge(merged) {
    const i = merged.indexOf('\n' + BEGIN), j = merged.indexOf(END);
    if (i < 0 || j < 0) throw new Error('합본에서 class 블록 표시를 찾지 못했다.');
    const s = merged.slice(0, i) + merged.slice(j + END.length);
    if (s.split(NOTZZ_NEW).length - 1 !== 1) throw new Error('합본의 notZz 변경을 찾지 못했다.');
    return s.replace(NOTZZ_NEW, NOTZZ_OLD);
}
function balanced(s) {
    let d = 0;
    for (const ch of s.replace(/\/\/[^\n]*/g, '').replace(/'(?:[^'\\]|\\.)*'/g, "''")) {
        if (ch === '{') d++; else if (ch === '}') { d--; if (d < 0) return false; }
    }
    return d === 0;
}

function main() {
    const src = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'AIroom', 'storage.rules'));
    const original = fs.readFileSync(src, 'utf8').replace(/\r\n/g, '\n');
    const classBlock = fs.readFileSync(path.join(__dirname, 'storage.class.rules'), 'utf8').replace(/\r\n/g, '\n');
    const merged = merge(original, classBlock);
    if (unmerge(merged) !== original) throw new Error('백암이와 쭘 부분이 바뀌었다. 합본을 쓰지 않는다.');
    if (!balanced(merged)) throw new Error('합본의 중괄호가 맞지 않는다.');
    for (const must of ['match /zzoom/{mid}/{rest=**}', 'function baekam()', 'match /class/{rest=**}', "top != 'class'"]) {
        if (!merged.includes(must)) throw new Error('합본에 빠진 것: ' + must);
    }
    const outDir = path.join(__dirname, 'out');
    fs.mkdirSync(outDir, { recursive: true });
    const out = path.join(outDir, 'storage.merged.rules');
    fs.writeFileSync(out, merged);
    console.log(`합본 작성: ${out}\n원본: ${src}\n백암이와 쭘 부분 보존 확인: 같음(${original.length}자)\n합본 ${merged.length}자`);
}
if (require.main === module) {
    try { main(); } catch (e) { console.error('실패: ' + e.message); process.exit(1); }
}
module.exports = { merge, unmerge, balanced, NOTZZ_OLD, NOTZZ_NEW, BEGIN, END };
