// 교사 개인정보 수집 동의(설계서 5-1 표 그대로). 문구가 바뀌면 CONSENT_VER 를 올린다 — 다음 로그인 때 다시 받는다.
// 이 문구는 실행자가 쓴 원고이며 사용자 확인을 받아야 한다.
import { h } from './ui.js';

export const CONSENT_VER = 3;   // lib/auth.js 와 같아야 한다

export const CONSENT_ROWS = [
  ['수집 목적', '선생님 본인 확인과 반 주인 표시'],
  ['수집 항목', '구글 계정 고유 번호(uid), 이메일, 이름, 프로필 사진 주소(구글이 로그인 때 넘겨주는 값이며 Firebase 인증 기록에 저장됩니다), 선생님이 적는 화면 이름'],
  ['보유 기간', '회원 탈퇴 때까지 보관합니다. 마지막 로그인 뒤 1년 동안 쓰지 않으면 지웁니다.'],
  ['거부 권리와 불이익', '동의하지 않을 수 있습니다. 다만 동의하지 않으면 반을 만들 수 없습니다.'],
  ['맡기는 곳', 'Google(Firebase 인증, 데이터 저장), Vercel(서버), Upstash(서버 임시 저장), Upstage(문제 자동 만들기: 선생님이 고른 수업 자료의 글을 보냅니다. 사진이나 스캔한 쪽은 선생님이 \'글자 읽기\'를 누를 때만 그 쪽 그림을 보냅니다. 학생 이름, 학생 글, 학생 사진은 보내지 않습니다)']
];

// onAgree() 는 동의 체크 뒤 로그인 단추를 누를 때 불린다. 동의하지 않으면 단추가 눌리지 않는다.
export function consentView({ onAgree, busy = false }) {
  // 단추를 disabled 로 막으면 키보드로 닿지 않아 왜 못 누르는지 들을 수 없다. 그래서 aria-disabled 로 두고, 누르면 까닭을 알린다.
  const box = h('input', { type: 'checkbox', id: 'consent-ok', 'aria-describedby': 'consent-note' });
  const go = h('button', { class: 'btn-primary entry-go', type: 'button', 'aria-disabled': 'true', 'aria-describedby': 'consent-note' },
    busy ? '로그인하는 중…' : 'Google 계정으로 로그인');
  const note = h('p', { class: 'consent-note small', id: 'consent-note', 'aria-live': 'polite' }, '위 칸에 동의 표시를 하면 로그인할 수 있어요.');
  const sync = () => {
    const ok = box.checked && !busy;
    go.setAttribute('aria-disabled', ok ? 'false' : 'true');
    go.classList.toggle('is-disabled', !ok);
    note.textContent = busy ? '구글 로그인 창이 열려요. 잠시 기다려 주세요.' : box.checked ? '' : '위 칸에 동의 표시를 하면 로그인할 수 있어요.';
    note.classList.remove('is-asked');
  };
  box.addEventListener('change', sync);
  go.addEventListener('click', () => {
    if (busy) return;
    if (!box.checked) { note.textContent = '먼저 위 칸을 눌러 동의 표시를 해 주세요.'; note.classList.add('is-asked'); box.focus(); return; }
    onAgree();
  });
  sync();

  const table = h('table', { class: 'plain' },
    h('caption', { class: 'sr-only' }, '개인정보 수집과 이용 안내'),
    h('tbody', {}, CONSENT_ROWS.map(([k, v]) => h('tr', {}, h('th', { scope: 'row' }, k), h('td', {}, v)))));

  return h('section', { class: 'section stack measure consent' },
    h('h1', {}, '선생님 로그인'),
    h('p', {}, '구글 계정으로 선생님을 확인합니다. 아래 개인정보 수집과 이용에 동의해 주세요(개인정보 보호법 제15조).'),
    table,
    h('label', { class: 'check', for: 'consent-ok' }, box, h('span', {}, `위 내용을 읽었고 개인정보 수집과 이용에 동의합니다. (동의서 ${CONSENT_VER}판)`)),
    go,
    note,
    h('p', { class: 'muted small' }, '학생은 이름이나 이메일 없이 개인 코드와 별명만 씁니다.')
  );
}
