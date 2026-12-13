const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const studentPath = path.join(__dirname, '../uploaded-preview/zzoom-class/public/student.js');
// 실행 가능한 student.js 본문을 VM에 올리고 import 의존성만 가짜로 연결한다.
const studentSource = fs.readFileSync(studentPath, 'utf8')
  .replace(/^import .*;\s*$/gm, '')
  .replace(/\bexport\s+/g, '') + '\nglobalThis.__startStudent = startStudent; globalThis.__noticeVersion = STUDENT_NOTICE_VERSION;';

function makeStudent({ session = {} } = {}) {
  const views = [];
  const writes = [];
  const calls = { studentCall: 0, join: [], resume: 0 };
  const api = {
    studentCall: async () => { calls.studentCall++; return {}; },
    join: (...args) => { calls.join.push(args); return new Promise(() => {}); },
    studentResume: async () => { calls.resume++; return null; },
    loadPass: () => null,
    isKicked: () => false,
  };
  const h = (tag, attrs = {}, ...children) => ({
    tag, attrs, children: children.flat(Infinity), value: '', disabled: false,
    focus() {}, addEventListener() {},
  });
  const context = {
    h,
    show: node => { views.push(node); },
    topRight() {},
    kstText: String,
    errText: String,
    fieldError() {},
    clearFieldError() {},
    api,
    mountLesson() {},
    sessionStorage: {
      getItem: key => session[key] ?? null,
      setItem: (key, value) => { writes.push([key, String(value)]); session[key] = String(value); },
      removeItem: key => { delete session[key]; },
    },
    document: { hidden: false, addEventListener() {}, removeEventListener() {} },
    setInterval: () => 1,
    clearInterval() {},
    location: { href: '/' },
    window: {},
  };
  vm.runInNewContext(studentSource, context, { filename: studentPath });
  return { startStudent: context.__startStudent, noticeVersion: context.__noticeVersion, views, calls, writes, session };
}

function textOf(node) {
  if (typeof node === 'string') return node;
  if (!node || typeof node !== 'object') return '';
  return (node.children || []).map(textOf).join(' ');
}

function findNode(node, predicate) {
  if (!node || typeof node !== 'object') return null;
  if (predicate(node)) return node;
  for (const child of node.children || []) {
    const found = findNode(child, predicate);
    if (found) return found;
  }
  return null;
}

function confirmNotice(view) {
  const button = findNode(view, node => node.tag === 'button' && textOf(node) === '확인했어요');
  assert.ok(button, '안내 확인 버튼이 화면에 있어야 합니다');
  button.attrs.onclick();
}

test('처음 코드 진입은 쉬운 안내를 먼저 보이고 확인 전 학생 요청이 없다', async () => {
  const app = makeStudent();
  await app.startStudent({ code: 'ABCD-EFGH' });

  const notice = app.views.at(-1);
  assert.match(textOf(notice), /들어가기 전에 알아봐요/);
  assert.match(textOf(notice), /선생님은 네 번호와 별명, 접속·활동 상태, 손들기, 판서를 볼 수 있어요/);
  assert.match(textOf(notice), /함께 쓰는 판서는 같은 반 수업에 들어온 친구들도 볼 수 있어요/);
  assert.match(textOf(notice), /다른 앱을 살펴보지 않고, 카메라와 마이크도 사용하지 않아요/);
  assert.match(textOf(notice), /학년도가 끝날 때까지/);
  assert.match(textOf(notice), /수업이 자동으로 끝나기로 한 시각에서 한 달쯤 지나면 정리를 시작해요/);
  assert.match(textOf(notice), /선생님이 일찍 끝내면 기준 시각이 최대 3시간 달라질 수 있어요/);
  assert.match(textOf(notice), /실제로 지워지기까지는 더 걸릴 수 있어요/);
  assert.match(textOf(notice), /이 앱은 네 채팅, 그림, 과제를 AI에게 알아서 보내지 않아요/);
  assert.match(textOf(notice), /나중에 선생님이 고르는 AI 문제 만들기 기능이 생길 수 있어요/);
  assert.match(textOf(notice), /선생님은 학생의 과제나 이름을 넣지 않아야 해요/);
  assert.match(textOf(notice), /지금은 아직 쓸 수 없어요/);
  assert.match(textOf(notice), /아직 정해지지 않았어요/);
  assert.doesNotMatch(textOf(notice), /법적 동의|동의합니다/);
  assert.equal(app.calls.studentCall, 0);
  assert.equal(app.calls.join.length, 0);
  assert.equal(app.calls.resume, 0);
});

test('확인하면 코드 입력 화면을 거쳐 QR 미리 채움 코드를 그때 제출한다', async () => {
  const app = makeStudent();
  await app.startStudent({ code: 'ABCD-EFGH' });
  assert.equal(app.calls.join.length, 0);

  confirmNotice(app.views.at(-1));

  const codeView = app.views.find(view => findNode(view, node => node.tag === 'input' && node.attrs['aria-label'] === '내 코드 8자리'));
  assert.ok(codeView, '확인 후 코드 입력 화면이 표시되어야 합니다');
  const codeInput = findNode(codeView, node => node.tag === 'input' && node.attrs['aria-label'] === '내 코드 8자리');
  assert.equal(codeInput.value, 'ABCD-EFGH');
  assert.deepEqual(app.calls.join, [['ABCDEFGH', undefined]]);
  assert.equal(app.calls.studentCall, 0);
});

test('현재 안내 버전이 저장된 탭은 안내를 건너뛰고 출입증 이어 들어가기를 진행한다', async () => {
  const app = makeStudent({ session: { class_student_notice_version: makeStudent().noticeVersion } });
  await app.startStudent({ resume: true });

  assert.doesNotMatch(textOf(app.views.at(-1)), /들어가기 전에 알아봐요/);
  assert.equal(app.calls.resume, 1);
  assert.equal(app.calls.studentCall, 0);
});

test('이전 버전 3을 저장한 탭은 버전 4 안내를 다시 확인해야 한다', async () => {
  const app = makeStudent({ session: { class_student_notice_version: '3' } });
  await app.startStudent({ resume: true });

  assert.equal(app.noticeVersion, '4');
  assert.match(textOf(app.views.at(-1)), /들어가기 전에 알아봐요/);
  assert.equal(app.calls.resume, 0);
  assert.equal(app.calls.studentCall, 0);

  confirmNotice(app.views.at(-1));
  assert.equal(app.calls.resume, 1);
  assert.deepEqual(app.writes, [['class_student_notice_version', app.noticeVersion]]);
});

test('새 탭의 빈 저장소에서는 확인 전 학생 이어 들어가기 요청이 없다', async () => {
  const app = makeStudent({ session: {} });
  await app.startStudent({ resume: true });

  assert.match(textOf(app.views.at(-1)), /들어가기 전에 알아봐요/);
  assert.equal(app.calls.resume, 0);
  assert.equal(app.calls.studentCall, 0);

  confirmNotice(app.views.at(-1));
  assert.equal(app.calls.resume, 1);
});

test('안내 표시는 버전만 저장하고 코드나 실명은 남기지 않는다', async () => {
  const app = makeStudent();
  await app.startStudent({ code: 'ABCD-EFGH' });
  confirmNotice(app.views.at(-1));

  assert.deepEqual(app.writes, [['class_student_notice_version', app.noticeVersion]]);
  assert.deepEqual(Object.keys(app.session), ['class_student_notice_version']);
  assert.doesNotMatch(JSON.stringify(app.writes), /ABCD|ABCDEFGH|학생실명/);
});
