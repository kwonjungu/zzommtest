'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const rulesPath = path.join(__dirname, '..', 'rules', 'firestore.class.rules');

function stripLineComments(source) {
    return source.replace(/\/\/[^\n]*/g, '');
}

function matchBlock(source, pattern) {
    const match = pattern.exec(source);
    assert.ok(match, `규칙 블록을 찾지 못했습니다: ${pattern}`);
    const open = match.index + match[0].lastIndexOf('{');
    let depth = 0;
    for (let i = open; i < source.length; i += 1) {
        if (source[i] === '{') depth += 1;
        if (source[i] === '}') depth -= 1;
        if (depth === 0) return source.slice(open, i + 1);
    }
    assert.fail(`규칙 블록의 중괄호가 닫히지 않았습니다: ${pattern}`);
}

test('phase0 class_ 규칙은 브라우저 직접 read/get을 fail-closed로 막는다', () => {
    const rules = stripLineComments(fs.readFileSync(rulesPath, 'utf8'));
    const roots = [
        /match \/class_rooms\/\{rid\}\s*\{/,
        /match \/class_lessons\/\{lid\}\s*\{/,
        /match \/class_teachers\/\{uid\}\s*\{/
    ];

    for (const pattern of roots) {
        const block = matchBlock(rules, pattern);
        assert.match(block, /function\s+classReleaseEnabled\s*\(\)\s*\{\s*return\s+false\s*;\s*\}/);
        assert.match(block, /function\s+classPhase\s*\(\)\s*\{\s*return\s+0\s*;\s*\}/);
        assert.match(block, /function\s+classReadEnabled\s*\(\)\s*\{\s*return\s+classReleaseEnabled\(\)\s*&&\s*classPhase\(\)\s*>=\s*1\s*;\s*\}/);
    }

    const allows = [...rules.matchAll(/allow\s+([a-z,\s]+):\s*if\s*([^;]+);/g)];
    const directReadAllows = allows.filter(([, operations]) => /\b(?:read|get)\b/.test(operations));
    assert.ok(directReadAllows.length > 0, '검사할 read/get 규칙이 있어야 합니다');
    for (const [, operations, condition] of directReadAllows) {
        assert.ok(
            /^\s*false\s*$/.test(condition) || /\bclassReadEnabled\s*\(\s*\)/.test(condition),
            `allow ${operations.trim()} 경로에 phase gate가 없습니다: ${condition.trim()}`
        );
    }

    const listOrWriteAllows = allows.filter(([, operations]) => /\b(?:list|write)\b/.test(operations));
    assert.ok(listOrWriteAllows.length > 0, 'list/write 거부 규칙이 있어야 합니다');
    for (const [, operations, condition] of listOrWriteAllows) {
        assert.match(condition, /^\s*false\s*$/, `allow ${operations.trim()}은 계속 false여야 합니다`);
    }
});
