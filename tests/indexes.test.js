'use strict';
// 감사 3차 D1 이 다시 생기지 않게: lib/ 의 모든 fb.query 호출은 복합 색인이 필요 없는 모양이어야 한다.
// Firestore 는 단일 필드 색인을 자동으로 만들지만, 같음 조건 둘 이상, 같음과 범위 섞기, 조건과 다른 필드 정렬은 복합 색인이 필요하다.
// 이 저장소에는 색인 정의(firestore.indexes.json)를 두지 않으므로 그런 질의를 쓰면 운영에서 실패한다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

function libFiles(dir) {
    const out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...libFiles(p)); else if (e.name.endsWith('.js')) out.push(p);
    }
    return out;
}
// '.query(' 부터 괄호 짝이 맞는 곳까지 잘라 낸다
function queryCalls(src) {
    const calls = [];
    let i = 0;
    while ((i = src.indexOf('.query(', i)) !== -1) {
        let d = 0, j = i + 6;
        for (; j < src.length; j++) { if (src[j] === '(') d++; else if (src[j] === ')') { d--; if (d === 0) break; } }
        calls.push({ at: i, text: src.slice(i, j + 1) });
        i = j;
    }
    return calls;
}
const COND = /\[\s*'([^']+)'\s*,\s*'(==|!=|<|<=|>|>=|in|not-in|array-contains|array-contains-any)'/g;

test('lib/ 의 Firestore 질의는 조건 하나, 정렬은 그 조건 필드만(복합 색인 없이 도는 모양)', () => {
    const root = path.join(__dirname, '..', 'lib');
    const bad = [];
    let n = 0;
    for (const f of libFiles(root)) {
        if (f.endsWith(path.join('shared', 'gcp.js'))) continue;   // 어댑터 구현 자체
        const src = fs.readFileSync(f, 'utf8');
        for (const c of queryCalls(src)) {
            n++;
            const conds = [...c.text.matchAll(COND)].map(m => m[1]);
            const ob = /orderBy\s*:\s*\[\s*'([^']+)'/.exec(c.text);
            const line = src.slice(0, c.at).split('\n').length;
            const where = `${path.relative(root, f)}:${line}`;
            if (conds.length > 1) bad.push(`${where} 조건 ${conds.length}개`);
            if (ob && conds.length && ob[1] !== conds[0]) bad.push(`${where} 조건(${conds[0]})과 다른 필드 정렬(${ob[1]})`);
        }
    }
    assert.ok(n >= 5, '질의 호출을 찾지 못함(검사기 고장?) ' + n);
    assert.deepStrictEqual(bad, []);
});

test('검사기가 실제로 잡는지: 복합 질의 예시는 걸린다', () => {
    const sample = "fb.query(c, { where: [['page', '==', 1], ['epoch', '<', 2]], limit: 5 }); fb.query(c, { where: [['page', '==', 1]], orderBy: ['at', 'asc'] });";
    const calls = queryCalls(sample);
    assert.strictEqual(calls.length, 2);
    assert.strictEqual([...calls[0].text.matchAll(COND)].length, 2);
    assert.strictEqual(/orderBy\s*:\s*\[\s*'([^']+)'/.exec(calls[1].text)[1], 'at');
});
