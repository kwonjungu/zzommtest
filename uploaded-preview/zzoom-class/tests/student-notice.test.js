'use strict';

// 1단계 학생 안내는 코드/QR 입장과 기존 출입증 재개보다 먼저 표시되어야 한다.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const publicDir = path.join(__dirname, '..', 'public');

function element(tag, attrs = {}, ...children) {
  const listeners = { ...(typeof attrs.onclick === 'function' ? { click: attrs.onclick } : {}) };
  return {
    tag, attrs, children: children.flat().filter(child => child != null),
    textContent: '', value: attrs.value || '',
    addEventListener(name, fn) { listeners[name] = fn; },
    async trigger(name, event = {}) { return listeners[name]?.(event); },
    focus() {},
    querySelector() { return null; }
  };
}

function findElement(node, predicate) {
  if (!node || typeof node !== 'object') return null;
  if (predicate(node)) return node;
  for (const child of node.children || []) {
    const found = findElement(child, predicate);
    if (found) return found;
  }
  return null;
}

function textOf(node) {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  return [node.textContent || '', ...(node.children || []).map(textOf)].join(' ');
}

function loadStudent({ session = new Map(), code = '', resume = false } = {}) {
  let source = fs.readFileSync(path.join(publicDir, 'student.js'), 'utf8')
    .replace(/^import .*;\n/gm, '')
    .replace(/^export /gm, '');
  source += '\nglobalThis.__student = { startStudent };';

  const shown = [];
  const calls = [];
  const api = {
    loadPass: () => null,
    join: async value => {
      calls.push({ kind: 'join', value });
      throw Object.assign(new Error('별명을 적어 주세요.'), { code: 'nick_required' });
    },
    studentResume: async () => { calls.push({ kind: 'resume' }); return null; }
  };
  const context = vm.createContext({
    api, h: element,
    show: node => { shown.push(node); return node; },
    topRight() {}, toast() {}, kstText() {}, errText: e => e?.message || '',
    fieldError() {}, clearFieldError() {},
    sessionStorage: {
      getItem: key => session.get(key) || null,
      setItem: (key, value) => session.set(key, String(value)),
      removeItem: key => session.delete(key)
    },
    location: { href: '/', host: 'example.test' },
    window: { clipboardData: { getData: () => '' } },
    document: { addEventListener() {}, removeEventListener() {}, hidden: false },
    setInterval: () => 1, clearInterval() {}, setTimeout, clearTimeout
  });
  vm.runInContext(source, context, { filename: 'public/student.js' });
  return { startStudent: context.__student.startStudent, shown, calls, session, code, resume };
}

test('학생 안내를 확인하기 전에는 QR 코드 제출 요청이 나가지 않는다', async () => {
  const h = loadStudent({ code: 'ABCD-EFGH' });
  await h.startStudent({ code: h.code });

  assert.match(textOf(h.shown.at(-1)), /들어가기 전에 알아봐요/);
  assert.match(textOf(h.shown.at(-1)), /선생님은 네 번호와 별명, 접속·활동 상태, 손들기, 판서를 볼 수 있어요/);
  assert.match(textOf(h.shown.at(-1)), /다른 앱을 살펴보지 않고, 카메라와 마이크도 사용하지 않아요/);
  assert.match(textOf(h.shown.at(-1)), /최대 3시간 달라질 수 있어요/);
  assert.match(textOf(h.shown.at(-1)), /채팅, 그림, 과제를 AI에게 알아서 보내지 않아요/);
  assert.equal(h.calls.length, 0);
  assert.equal(h.session.has('class_student_notice_version'), false);

  const confirm = findElement(h.shown.at(-1), node => node.tag === 'button' && node.children.includes('확인했어요'));
  assert.ok(confirm);
  await confirm.trigger('click');
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(h.session.get('class_student_notice_version'), '4');
  assert.deepEqual(h.calls.filter(call => call.kind === 'join').map(call => call.value), ['ABCDEFGH']);
  assert.equal(h.session.get('class_student_notice_version').includes('ABCD'), false, '코드 원문을 안내 표식에 넣지 않는다');
});

test('탭마다 학생 안내를 확인해야 하며 확인 뒤에만 기존 출입증 재개가 가능하다', async () => {
  const firstTab = loadStudent({ session: new Map([['class_student_notice_version', '3']]) });
  await firstTab.startStudent({ resume: true });
  assert.equal(firstTab.calls.length, 0);
  const confirm = findElement(firstTab.shown.at(-1), node => node.tag === 'button' && node.children.includes('확인했어요'));
  await confirm.trigger('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(firstTab.calls.map(call => call.kind), ['resume']);

  const newTab = loadStudent();
  await newTab.startStudent({ resume: true });
  assert.equal(newTab.calls.length, 0, '새 탭에는 확인 기록이 없어 안내부터 다시 보여야 합니다.');
  assert.match(textOf(newTab.shown.at(-1)), /확인했어요/);
});

test('학생 안내 확인 표식에는 버전만 저장하고 이름이나 코드를 저장하지 않는다', async () => {
  const h = loadStudent({ code: 'K7QM-3XPA' });
  await h.startStudent({ code: h.code });
  const confirm = findElement(h.shown.at(-1), node => node.tag === 'button' && node.children.includes('확인했어요'));
  await confirm.trigger('click');
  const marker = h.session.get('class_student_notice_version');
  assert.equal(marker, '4');
  assert.doesNotMatch(marker, /K7QM|별명|이름/);
});
