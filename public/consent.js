// 교사 개인정보 수집 동의(설계서 5-1 표 그대로). 문구가 바뀌면 CONSENT_VER 를 올린다 — 다음 로그인 때 다시 받는다.
// 이 문구는 실행자가 쓴 원고이며 사용자 확인을 받아야 한다.
import { h } from './ui.js';

export const CONSENT_VER = 1;

export const CONSENT_ROWS = [
  ['수집 목적', '교사 본인 확인과 반 주인 표시'],
  ['수집 항목', '구글 계정 고유 번호(uid), 이메일, 이름, 프로필 사진 주소(구글이 로그인 때 넘겨주는 값이며 Firebase 인증 기록에 저장됩니다), 선생님이 적는 화면 이름'],
  ['보유 기간', '회원 탈퇴 때까지 보관합니다. 마지막 로그인 뒤 1년 동안 쓰지 않으면 지웁니다.'],
  ['거부 권리와 불이익', '동의하지 않을 수 있습니다. 다만 동의하지 않으면 반을 만들 수 없습니다.'],
  ['맡기는 곳', 'Google(Firebase 인증, 데이터 저장), Vercel(서버), Upstash(서버 임시 저장)']
];

// onAgree() 는 동의 체크 뒤 로그인 단추를 누를 때 불린다. 동의하지 않으면 단추가 눌리지 않는다.
export function consentView({ onAgree, busy = false }) {
  const box = h('input', { type: 'checkbox', id: 'consent-ok' });
  const go = h('button', { class: 'btn-primary', disabled: true, type: 'button' }, busy ? '로그인하는 중…' : 'Google 계정으로 로그인');
  const note = h('p', { class: 'muted small' }, '동의해야 로그인 단추를 누를 수 있어요.');
  box.addEventListener('change', () => {
    go.disabled = !box.checked || busy;
    note.textContent = box.checked ? '' : '동의해야 로그인 단추를 누를 수 있어요.';
  });
  go.addEventListener('click', () => { if (box.checked) onAgree(); });

  const table = h('table', { class: 'plain' },
    h('tbody', {}, CONSENT_ROWS.map(([k, v]) => h('tr', {}, h('th', { scope: 'row' }, k), h('td', {}, v)))));

  return h('section', { class: 'section stack', style: 'max-width:720px' },
    h('h1', {}, '선생님, 반을 만들기 전에'),
    h('p', {}, '쭘 수업은 구글 계정으로 선생님을 확인합니다. 아래 개인정보 수집과 이용에 동의해 주세요(개인정보 보호법 제15조).'),
    table,
    h('label', { class: 'check', for: 'consent-ok' }, box, h('span', {}, `위 내용을 읽었고 개인정보 수집과 이용에 동의합니다. (동의서 ${CONSENT_VER}판)`)),
    h('div', { class: 'row' }, go),
    note,
    h('p', { class: 'muted small' }, '학생은 이름이나 이메일을 넣지 않습니다. 학생은 선생님이 나눠 준 개인 코드와 별명만 씁니다.')
  );
}
