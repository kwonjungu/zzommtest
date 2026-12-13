'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { CONSENT_VER } = require('../lib/auth');

test('서버와 교사 동의 화면의 동의 판 번호가 일치한다', () => {
    const consentSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'consent.js'), 'utf8');
    const match = consentSource.match(/export const CONSENT_VER\s*=\s*(\d+)\s*;/);

    assert.ok(match, 'public/consent.js에 CONSENT_VER가 선언되어야 합니다.');
    assert.equal(Number(match[1]), CONSENT_VER);
});
