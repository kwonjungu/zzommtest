// 쭘 수업 화면 시작점: 첫 화면(교사와 학생 갈림), 주소의 #code= 처리, 저장된 출입증으로 이어 들어가기.
import { h, show, topRight } from './ui.js';
import { loadPass } from './api.js';

// 첫 화면: 큰 단추 두 개뿐. 낱말 하나(학생, 선생님)만 읽어도 고를 수 있게 한다.
function home() {
  topRight();
  const pick = (who, name, todo, cls) => {
    const sub = h('span', { class: 'who-do' }, todo);
    const b = h('button', { class: `who ${cls}`, type: 'button' }, h('span', { class: 'who-name' }, name), ' ', sub);
    b.addEventListener('click', () => { b.disabled = true; sub.textContent = '여는 중…'; go(who); });   // 느린 무선망에서도 바로 반응이 보이게
    return h('div', { class: 'who-box' }, b, h('a', { class: 'help-link who-help', href: `/help/${who}.html` }, `${name} 사용 방법`));
  };
  show(h('section', { class: 'section entry-home' },
    h('img', { class: 'jjumi', src: '/assets/theme/jjumi-hello.svg', alt: '' }),
    h('h1', {}, '학생인가요, 선생님인가요?'),
    h('div', { class: 'who-list' },
      pick('student', '학생', '코드로 들어가기', 'btn-primary'),
      pick('teacher', '선생님', '로그인하고 수업 열기', 'btn-ghost'))));
}

let teacherOn = false;   // 교사 화면을 한 번이라도 불렀는가(뒤로 가기 때 정리할 것이 있는가)
async function go(who, opts = {}) {
  try {
    if (who === 'teacher') teacherOn = true;
    if (who === 'student') (await import('./student.js')).startStudent(opts);
    else (await import('./teacher.js')).startTeacher(opts);
  } catch (e) {
    show(h('section', { class: 'section' }, h('h2', {}, '화면을 불러오지 못했어요'), h('p', { class: 'muted' }, String(e?.message || e)),
      h('button', { class: 'btn-primary', onclick: () => location.reload() }, '다시 불러오기')));
  }
}

function boot() {
  const m = /[#&]code=([^&]+)/.exec(location.hash);
  if (m) {
    const code = decodeURIComponent(m[1]);
    history.replaceState(null, '', location.pathname);   // 주소창에 코드가 남지 않게
    return go('student', { code });
  }
  if (location.hash === '#teacher') return go('teacher');
  if (loadPass()) return go('student', { resume: true });
  home();
}

boot();
// 선생님 화면에서 뒤로 가기로 '#teacher' 가 빠지면 첫 화면으로(학생 화면은 기록을 쌓지 않는다)
// 첫 화면만 바꾸면 수업 구독과 타이머가 뒤에 남아 읽기가 계속 나간다. 먼저 교사 화면을 걷는다(R4-16)
window.addEventListener('popstate', async () => {
  if (location.hash) return;
  if (teacherOn) { try { await (await import('./teacher.js')).stopTeacher(); } catch { /* 정리 실패해도 첫 화면은 띄운다 */ } }
  home();
});
export { go, home };
