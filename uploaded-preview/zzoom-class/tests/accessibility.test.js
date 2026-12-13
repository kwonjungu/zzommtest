'use strict';
// 0단계 동의·교사 화면 접근성 회귀 검수: 키보드 경로, 오류 연결, 대비와 200% 확대 재배치를 확인한다.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const html = read('public/index.html');
const css = read('public/style.css');
const ui = read('public/ui.js');
const consent = read('public/consent.js');
const teacher = read('public/teacher.js');

function luminance(hex) {
  const values = hex.match(/[\da-f]{2}/gi).map(value => parseInt(value, 16) / 255)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
}

function contrast(foreground, background) {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

test('전역 화면은 자동 낭독하지 않고 필요한 알림 역할을 보존한다', () => {
  assert.match(html, /<main id="view"[^>]*tabindex="-1"[^>]*>/);
  assert.doesNotMatch(html.match(/<main\b[^>]*>/)[0], /aria-live=/);
  assert.match(html, /id="toast"[^>]*role="status"/);
  assert.match(ui, /t\.setAttribute\('role', error \? 'alert' : 'status'\)/);
});

test('보조 글자는 일반 텍스트 대비 4.5:1 이상이며 기존 색 토큰 적용처도 확인한다', () => {
  const foreground = css.match(/--ink-48:\s*(#[\da-f]{6})/i)?.[1];
  const white = css.match(/--white:\s*(#[\da-f]{6})/i)?.[1];
  const parchment = css.match(/--parch:\s*(#[\da-f]{6})/i)?.[1];
  assert.ok(foreground && white && parchment, '필수 색 토큰이 있어야 합니다.');
  assert.ok(contrast(foreground, white) >= 4.5, '흰 바탕의 보조 글자 대비');
  assert.ok(contrast(foreground, parchment) >= 4.5, 'parch 바탕의 보조 글자 대비');
  for (const selector of ['.muted', '.placeholder', '.seat-state', '.seat--left', '.code-card .how']) {
    assert.ok(css.includes(selector), `${selector} 토큰 사용처를 재검토해야 합니다.`);
  }
  assert.match(css, /\.seat--stale\s*\{[^}]*border-style:\s*dashed/);
  assert.doesNotMatch(css.match(/\.seat--stale\s*\{[^}]*\}/)?.[0] || '', /opacity:/);
});

test('0단계 동의 화면은 Tab으로 체크와 로그인에 닿고 안내를 연결한다', () => {
  assert.match(consent, /type: 'checkbox', id: 'consent-ok', 'aria-describedby': 'consent-note'/);
  assert.match(consent, /class: 'check', for: 'consent-ok'/);
  assert.match(consent, /type: 'button', 'aria-disabled': 'true', 'aria-describedby': 'consent-note'/);
  assert.match(consent, /id: 'consent-note', 'aria-live': 'polite'/);
  assert.match(css, /button:focus-visible[^\{]*\{[^}]*outline:\s*3px solid var\(--blue-focus\)/s);
  assert.match(css, /\.check:focus-within\s*\{[^}]*outline:\s*3px solid var\(--blue-focus\)/s);
});

test('교사 첫 입력 오류는 입력칸·오류 글을 연결하고 초점을 유지한다', () => {
  assert.match(teacher, /id: 'teacher-screen-name'/);
  assert.match(teacher, /h\('label', \{ for: 'teacher-screen-name' \}, '화면 이름'\)/);
  assert.match(teacher, /fieldError\(inp, '화면 이름을 적어 주세요\.'\)/);
  assert.match(ui, /class: 'field-error', role: 'alert'/);
  assert.match(ui, /input\.setAttribute\('aria-describedby', id\)/);
  assert.match(ui, /input\.setAttribute\('aria-invalid', 'true'\)/);
  assert.match(ui, /input\.focus\(\)/);
  assert.match(css, /input\[aria-invalid="true"\][\s\S]*?border:\s*3px solid var\(--ink\)/);
});

test('200% 확대에서 320px 폭까지 가로 고정 없이 재배치 규칙이 적용된다', () => {
  assert.match(css, /@media \(max-width:\s*640px\)/);
  assert.match(css, /\.choose\s*\{[^}]*grid-template-columns:\s*1fr/);
  assert.match(css, /\.topbar\s*\{[^}]*height:\s*auto/);
  assert.match(css, /\.topbar-right\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(css, /table\.plain th, table\.plain td\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.doesNotMatch(css, /min-width:\s*(?:[5-9]\d{2}|[1-9]\d{3,})px/);
});

test('#view와 .view는 긴 토큰을 잘라내지 않고 줄바꿈한다', () => {
  const main = html.match(/<main\b[^>]*>/)?.[0] || '';
  assert.match(main, /\bid="view"/);
  assert.match(main, /\bclass="[^"]*\bview\b[^"]*"/);

  const viewRule = css.match(/#view\s*,\s*\.view\s*\{([^}]*)\}/s)?.[1] || '';
  assert.match(viewRule, /overflow-wrap:\s*anywhere\s*;/);
  assert.doesNotMatch(viewRule, /overflow(?:-x)?:\s*(?:hidden|clip)/);
});
