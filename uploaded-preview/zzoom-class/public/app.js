// 쭘 수업 화면 시작점: 첫 화면(교사와 학생 갈림), 주소의 #code= 처리, 저장된 출입증으로 이어 들어가기.
import { h, show, topRight } from './ui.js';
import { loadPass, runtimeConfig } from './api.js';

function home(phase = 1) {
  topRight();
  if (phase === 0) {
    return show(h('section', { class: 'section stack narrow' },
      h('p', { class: 'muted small' }, '서비스 준비 안내'),
      h('h1', {}, '쭘 수업은 준비 중이에요'),
      h('p', {}, '실제 반 만들기와 학생 입장은 아직 열리지 않았어요. 준비가 끝나면 이 화면에서 시작할 수 있어요.'),
      h('button', { class: 'btn-primary', type: 'button', onclick: () => go('teacher') }, '선생님으로 시작'),
      h('div', { class: 'card stack' },
        h('h2', {}, '먼저 체험해 보세요'),
        h('p', {}, '실제 계정이나 수업 자료를 사용하지 않는 별도 미리보기예요.'),
        h('a', { class: 'btn-primary', href: '/demo.html' }, '기능 미리보기'))));
  }
  show(h('section', { class: 'section' },
    h('h1', {}, '쭘 수업'),
    h('p', { class: 'muted' }, '선생님과 학생이 함께 그리고 이야기하는 실시간 수업'),
    h('div', { class: 'choose' },
      h('div', { class: 'card' },
        h('h2', {}, '학생이에요'),
        h('p', {}, '선생님이 나눠 준 코드 카드를 준비하세요.'),
        h('button', { class: 'btn-primary btn-kid', type: 'button', onclick: () => go('student') }, '코드로 들어가기')),
      h('div', { class: 'card' },
        h('h2', {}, '선생님이에요'),
        h('p', {}, '구글 계정으로 로그인해 반을 만들고 수업을 엽니다.'),
        h('button', { class: 'btn-ghost', type: 'button', onclick: () => go('teacher') }, '선생님으로 시작')),
      h('div', { class: 'card' },
        h('h2', {}, '먼저 둘러보기'),
        h('p', {}, '실제 로그인 없이 교사와 학생 화면 흐름을 체험해요.'),
        h('button', { class: 'btn-plain', type: 'button', onclick: () => { location.href = '/demo.html'; } }, '기능 미리보기'))
    )));
}

async function go(who, opts = {}) {
  try {
    if (who === 'student') (await import('./student.js')).startStudent(opts);
    else (await import('./teacher.js')).startTeacher(opts);
  } catch (e) {
    show(h('section', { class: 'section' }, h('h2', {}, '화면을 불러오지 못했어요'), h('p', { class: 'muted' }, String(e?.message || e)),
      h('button', { class: 'btn-primary', onclick: () => location.reload() }, '다시 불러오기')));
  }
}

async function boot() {
  let phase = 0; // 설정을 읽을 수 없으면 실제 사용을 열지 않는다.
  try {
    const config = await runtimeConfig();
    phase = config.phase;
  } catch { /* 설정 확인 실패 시 안전하게 준비 화면을 유지한다 */ }
  if (phase === 0) {
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    return home(0);
  }
  const m = /[#&]code=([^&]+)/.exec(location.hash);
  if (m) {
    const code = decodeURIComponent(m[1]);
    history.replaceState(null, '', location.pathname);   // 주소창에 코드가 남지 않게
    return go('student', { code });
  }
  if (location.hash === '#teacher') return go('teacher');
  if (loadPass()) return go('student', { resume: true });
  home(phase);
}

boot();
export { go, home };
