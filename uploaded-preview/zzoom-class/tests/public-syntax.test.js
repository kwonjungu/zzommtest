'use strict';
// 화면 파일(public/*.js, ES 모듈) 문법 검사. 같은 이름 두 번 선언 같은 오류는 다른 시험이 api.js 를 불러오지 않아 놓친다(T02 검토).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const dir = path.join(__dirname, '..', 'public');
const files = fs.readdirSync(dir).filter(f => f.endsWith('.js'));

for (const f of files) {
    test(`public/${f} 문법`, () => {
        try { execFileSync(process.execPath, ['--check', path.join(dir, f)], { stdio: 'pipe' }); }
        catch (e) { assert.fail(String(e.stderr || e.message).split('\n').slice(0, 6).join('\n')); }
    });
}
