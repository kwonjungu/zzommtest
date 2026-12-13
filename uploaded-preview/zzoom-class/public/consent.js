// 교사 개인정보 수집 동의 화면. 문구와 서버 저장 필드의 대조 기준은 docs/DESIGN.md 5-1.
// CONSENT_VER 는 lib/auth.js 의 서버 기준값과 반드시 같아야 합니다. 안내가 바뀌면 두 값을 함께 올립니다.
// 개인정보·법률 관련 문구는 현재 코드 동작 설명이며 법률 자문이나 법적 적합성 확인이 아닙니다.
import { h } from './ui.js';

export const CONSENT_VER = 7;

// 동의 화면 핵심 안내. 자세한 처리 흐름은 아래 펼침 항목에서 동의 전에 확인할 수 있습니다.
export const CONSENT_ROWS = [
  ['수집 목적', 'Google 계정으로 교사를 확인하고 반의 소유자를 연결하며, 교사 화면 이름과 동의 상태를 운영하는 데 씁니다.'],
  ['수집 항목', 'Firebase Authentication에 연결될 수 있는 Google uid와 이메일·프로필 이름·프로필 사진 주소. 웹 기본 지속성에 따른 브라우저 로그인 상태와 별도로, 앱 서버는 화면 이름과 동의·로그인 시각을 기록합니다. 요청 제한에는 endpoint별 식별자(IP, 교사 UID, 반·학생 좌석 조합, 출입증·기기 식별자 등)와 짧은 요청 횟수 카운터를 씁니다. 모든 요청 제한 식별자는 Redis 키에 쓰기 전에 공통 경로에서 SHA-256으로 변환됩니다. 이 해시값은 반복 요청을 연결할 수 있는 가명 식별자이지 익명 정보가 아닙니다. 카운터의 짧은 만료 시간은 endpoint마다 다르며, 분 단위 카운터는 약 61초, 초 단위 카운터(퀴즈·판서 요청 등)는 약 2초입니다. 교사 API 요청 때 서버는 Firebase Identity Toolkit에서 UID의 validSince·disabled 상태를 조회합니다.'],
  ['보유 기간', '탈퇴 요청 때 먼저 앱 자료를 정리 대기열에 기록하고, 성공한 뒤 학생 접근을 막고 반 소유자를 비웁니다. 대기열 기록이 실패하면 HTTP 503 오류로 끝나며 접근·소유권 변경을 시작하지 않습니다. 반·수업 등 앱 소유 class_* 자료는 정리 작업이 비동기로 삭제하며 완료 시각은 보장되지 않습니다. 동의 저장 때 lastLoginAt을 기록하고, 최신 동의가 있는 교사 문서에 POST /teacher/session 요청이 오면 Phase 0을 포함해 갱신합니다. 동의하지 않았거나 동의 판이 오래된 세션 요청은 갱신하지 않습니다. lastLoginAt이 365일보다 오래되면 매일 실행되는 정리 작업이 같은 앱 자료 정리를 시작합니다. 공유 Firebase Authentication 계정은 이 앱의 탈퇴로 삭제되지 않고 남습니다. 해당 프로필의 보유·삭제 책임과 사용자 권리 행사 경로는 공개 전 확인이 필요합니다.'],
  ['거부 권리와 불이익', '동의를 거부할 수 있습니다. 동의하지 않으면 교사 Google 로그인, 반 만들기와 교사 기능을 이용할 수 없습니다.'],
  ['처리 서비스', 'Google/Firebase Authentication 및 Identity Toolkit, Firestore, Vercel 앱 서버, 공유 Upstash Redis를 사용합니다. Identity Toolkit은 교사 API 인증 때 UID 계정 상태를 조회하며 Redis는 짧은 요청 횟수 카운터를 보관합니다. 각 서비스의 처리 지역·법률상 위탁 관계와 로그 보유 기간은 공개 전 검토가 필요합니다.']
];

function disclosure(title, ...content) {
  return h('details', { class: 'card', style: 'padding:16px 20px' },
    h('summary', { style: 'min-height:44px; display:flex; align-items:center; cursor:pointer; font-weight:600' }, title),
    h('div', { class: 'stack', style: 'margin-top:12px' }, ...content));
}

// onAgree() 는 동의 체크 뒤 로그인 단추를 누를 때 불립니다.
export function consentView({ onAgree, busy = false }) {
  // disabled 대신 aria-disabled 를 써서 키보드 사용자도 막힌 까닭을 확인할 수 있습니다.
  const box = h('input', { type: 'checkbox', id: 'consent-ok', 'aria-describedby': 'consent-note' });
  const go = h('button', { class: 'btn-primary btn-kid', type: 'button', 'aria-disabled': 'true', 'aria-describedby': 'consent-note' },
    busy ? '로그인하는 중…' : '동의하고 Google 계정으로 로그인');
  const note = h('p', { class: 'muted small', id: 'consent-note', 'aria-live': 'polite' }, '먼저 위 내용을 확인하고 동의 표시를 해 주세요.');
  const sync = () => {
    const ok = box.checked && !busy;
    go.setAttribute('aria-disabled', ok ? 'false' : 'true');
    go.classList.toggle('is-disabled', !ok);
    note.textContent = busy ? 'Google 로그인 창이 열려요. 잠시 기다려 주세요.' : box.checked ? '동의하셨습니다. 로그인 단추를 누를 수 있어요.' : '먼저 위 내용을 확인하고 동의 표시를 해 주세요.';
  };
  box.addEventListener('change', sync);
  go.addEventListener('click', () => {
    if (busy) return;
    if (!box.checked) { note.textContent = '로그인하려면 동의 표시가 필요해요. 위 칸을 먼저 눌러 주세요.'; box.focus(); return; }
    onAgree();
  });
  sync();

  const table = h('table', { class: 'plain' },
    h('caption', { class: 'sr-only' }, '교사 개인정보 수집과 이용 핵심 안내'),
    h('tbody', {}, CONSENT_ROWS.map(([k, v]) => h('tr', {}, h('th', { scope: 'row' }, k), h('td', {}, v)))));

  const publicationBlock = h('aside', { class: 'band stack', role: 'note' },
    h('h2', {}, '공개 전 확인이 필요한 내용'),
    h('p', {}, '문의 경로 미정, 공개 전 확정 필요. 현재 앱 코드에는 개인정보 문의를 받을 연락처나 요청 경로가 없습니다.'),
    h('p', {}, '계정 탈퇴는 로그인 뒤 교사 화면의 ‘탈퇴’ 단추에서 요청할 수 있습니다. 요청은 먼저 앱 자료의 정리 대기열에 기록되며, 기록에 실패하면 HTTP 503 오류로 끝나고 접근 차단과 소유권 변경을 시작하지 않습니다. 기록에 성공하면 학생 접근을 막고 반 소유자를 비우며 교사 문서를 삭제합니다. 반·수업 등 앱 소유 class_* 자료는 보호된 정리 작업이 비동기로 삭제합니다. 공유 Firebase Authentication 사용자는 삭제하지 않고 남습니다. 탈퇴 API는 UID마다 분당 최대 3회로 제한됩니다.'),
    h('p', {}, '이 안내는 구현 상태를 설명하며 개인정보·법률 자문이 아닙니다. 법적 고지의 적합성, 서비스 간 위탁·국외 이전 여부, 각 플랫폼 로그의 내용과 보유 기간을 공개 전에 검토해야 합니다.'));

  const details = h('div', { class: 'stack' },
    disclosure('1. Google/Firebase Authentication에 연결되는 정보',
      h('p', {}, 'Google 로그인은 Firebase의 기본 인증 앱에서 실행됩니다. 로그인 과정에서 Firebase Authentication 계정에 Google 계정의 uid와 제공된 이메일, 프로필 이름, 프로필 사진 주소가 연결될 수 있습니다.'),
      h('p', {}, 'Firebase Authentication 웹 기본 지속성 설정에 따라 로그인 상태가 이 브라우저의 저장소에 유지되고, 저장소가 유지되는 동안 이후 방문 때 복원될 수 있습니다. 브라우저에서 이 앱을 로그아웃하거나 브라우저 저장소를 삭제하면 이 앱에서 유지하던 로그인 상태가 해제됩니다.'),
      h('p', {}, '브라우저에 유지되는 로그인 상태는 브라우저 쪽 인증 정보이며 서버에 저장되는 반·수업 자료나 교사 문서와는 다릅니다. 로그아웃이나 브라우저 저장소 삭제는 이 브라우저의 로그인 상태를 해제하는 동작이지, 서버에 저장된 자료 또는 Firebase Authentication 계정을 삭제하는 동작은 아닙니다.'),
      h('p', {}, '앱 서버 API 인증도 별개의 흐름입니다. 교사 API를 요청할 때 브라우저는 Firebase ID 토큰을 요청에 담아 서버로 보내고, 서버가 이를 확인합니다. ID 토큰을 보내는 것은 요청 인증이며 브라우저의 지속 로그인 상태를 서버 자료로 저장하는 것과는 다릅니다. 앱은 이메일과 프로필 사진 주소를 교사 문서에 복사하지 않습니다. 화면에 표시할 이름은 로그인 뒤 별도로 입력받아 앱 서버에 저장합니다.')),
     disclosure('2. 앱 서버와 Upstash Redis가 기록하는 정보',
      h('p', {}, 'Firestore의 class_teachers/{uid} 문서에서 uid는 문서 경로에 사용됩니다. 문서에는 교사가 입력한 화면 이름(name), 동의 판 번호(consentVer), 동의 시각(consentAt), 최초 문서 생성 시각(createdAt), 최근 로그인 시각(lastLoginAt)이 기록됩니다.'),
      h('p', {}, '시각은 서버가 기록한 밀리초 단위 시각입니다. 최초 생성 시각은 다시 동의해도 유지되고, 동의 시각은 동의 기록을 새로 쓸 때 갱신됩니다. 동의 저장 시 lastLoginAt도 현재 서버 시각으로 기록됩니다. 최신 동의 판과 일치하는 교사 문서가 있으면 Phase 0을 포함해 POST /teacher/session 요청 때마다 lastLoginAt을 갱신합니다. 교사 문서가 없거나 동의 판이 현재 판과 다르면 세션 요청으로 갱신하지 않습니다. 매일 실행되는 정리 작업은 lastLoginAt이 365일보다 오래된 교사에 대해 앱 자료 정리를 시작하며, 실제 삭제 완료 시각은 보장되지 않습니다.'),
       h('p', {}, '요청 제한은 endpoint에 따라 IP, 교사 UID, 반·학생 좌석 조합, 출입증 또는 기기에서 유래한 식별자 등을 기준으로 합니다. 카운터 키에는 endpoint 종류와 시간 구간도 포함됩니다. `K.rl` 공통 키 생성 경로는 전달받은 모든 rate-limit 식별자를 SHA-256으로 변환해 Redis 키를 만듭니다. 이 값은 반복 요청을 연결할 수 있는 가명 식별자이며 익명 정보가 아닙니다. 요청 횟수 카운터는 짧은 window로 만료되며 정확한 TTL은 endpoint마다 다릅니다. 현재 확인한 설정에는 분 단위 카운터의 약 61초, 퀴즈·판서 요청 등을 포함한 초 단위 카운터의 약 2초 TTL이 있습니다. 이는 Redis 카운터 키의 만료 시간이며 Upstash의 별도 서비스 로그 보유 기간을 뜻하지 않습니다. Redis의 다른 운영용 키와 정리 대기 정보도 class: 접두사로 관리합니다.')),
     disclosure('3. 서버 로그인과 계정 상태 확인',
       h('p', {}, '브라우저는 Firebase ID 토큰을 교사 API에 보냅니다. 앱 서버는 Google 공개 인증서로 서명과 RS256, 키 id, 프로젝트 audience, 발급자, 만료·발급 시각, 로그인 시각(auth_time), 사용자 uid, Google 로그인 제공자 여부를 확인합니다.'),
        h('p', {}, '모든 교사 API 인증 과정에서 서버는 확인 대상 UID를 Firebase Identity Toolkit accounts:lookup에 보내 계정 상태를 조회합니다. 응답에서 validSince과 disabled만 꺼내 사용해 토큰의 로그인 시각과 계정 활성 여부를 확인합니다. 비활성 계정이거나 토큰 auth_time이 validSince보다 앞서면 요청을 거절합니다. 이 조회는 서버가 수행하며 브라우저에 서비스 계정 자격 증명을 보내지 않습니다.'),
        h('p', {}, '계정 조회에 실패하거나 판정에 필요한 상태가 없으면 접근을 허용하지 않습니다. 앱은 Identity Toolkit 조회에 UID를 보내며, Google/Firebase 측 요청 로그의 내용과 보유 기간은 확인되지 않았습니다. ID 토큰은 앱 데이터베이스에 저장하도록 구현되어 있지 않지만 서버와 플랫폼의 요청·오류 로그 보유 현황은 별도 확인이 필요합니다.')),
    disclosure('4. 탈퇴와 삭제 시점',
      h('p', {}, '탈퇴 요청은 먼저 관련 반과 수업을 class:purge 대기열에 기록합니다. 기록이 실패하면 HTTP 503 오류로 끝나며 학생 접근 차단, 반 소유권 변경, 교사 문서 삭제를 시작하지 않습니다. 기록에 성공하면 학생 코드와 반 접근을 막고 반 소유자를 비우며, 교사 문서와 동의 기록은 요청 처리 중 삭제합니다. 반·수업과 하위 자료는 앱 소유 Firestore class_* 경로 및 class: 키만 대상으로 보호된 정리 작업이 비동기로 삭제합니다. 공유 Firebase Authentication 계정은 다른 앱과 공유되므로 삭제하지 않고 남습니다.'),
      h('p', {}, '정리 작업은 매일 실행되도록 설정되어 있고 CRON_SECRET 인증을 요구합니다. CLASS_PHASE 값과 관계없이 보호된 정리 경로가 허용됩니다. 작업은 실행 시간 한도와 대기열에 따라 여러 번에 나뉠 수 있어 완료 시각은 보장되지 않습니다. 탈퇴 API는 UID마다 분당 최대 3회로 제한됩니다.'),
      h('p', {}, '공유 Firebase Authentication 프로필의 보유·삭제 책임과 사용자가 권리를 행사할 경로는 아직 확정되지 않았습니다. 개인정보 문의·요청 경로도 미정입니다. 서비스별 위탁 관계, 국외 이전 여부, 플랫폼 로그의 보유 기간과 개인정보 안내의 법적 적합성은 공개 전에 검토해야 합니다. 이 안내는 그 책임 주체나 요청 절차가 해결됐다고 약속하지 않습니다.')),
    disclosure('5. 서비스 로그와 공개 전 검토',
       h('p', {}, '요청 제한 카운터 키는 endpoint별 짧은 TTL로 만료되며, 현재 확인한 설정은 분 단위 카운터 약 61초, 초 단위 카운터 약 2초입니다. 모든 endpoint가 같은 TTL을 쓰는 것은 아닙니다. 이는 Redis 카운터 키와 횟수의 만료 설정이며 Upstash가 처리하는 별도 운영 로그의 내용·보유 기간은 확인되지 않았습니다. 앱 서버도 일부 오류를 코드·메시지와 함께 로그에 기록합니다. Vercel과 Google/Firebase의 운영 로그 내용과 보유 기간도 이 코드만으로 확인할 수 없습니다.'),
      h('p', {}, '앱 설정상 Firestore는 zzoom DB(asia-northeast3), Vercel 함수는 icn1입니다. Firebase Authentication과 Upstash의 처리 지역은 확인되지 않았습니다.'),
      h('p', {}, '공유 Firebase Authentication 프로필의 보유·삭제 책임과 사용자 권리 행사 경로, 서비스 계약상 처리 위탁 관계, 국외 이전 고지 필요 여부, 문의·삭제 요청 대응 절차, 개인정보 처리방침 및 법적 적합성은 담당자가 공개 전에 검토하고 확정해야 합니다.')));

  return h('section', { class: 'section stack measure' },
    h('p', { class: 'muted small' }, '교사 Google 로그인 전에 확인해 주세요'),
    h('h1', {}, '교사 개인정보 안내와 동의'),
    h('p', {}, '아래 핵심 안내를 확인해 주세요. 각 항목을 펼치면 Firebase가 보관하는 정보와 앱 서버 기록, 탈퇴 후 삭제 흐름을 더 자세히 볼 수 있습니다. 전체 내용은 로그인 단추를 누르기 전에 열어 읽을 수 있습니다.'),
    table,
    publicationBlock,
    h('h2', {}, '자세히 보기'),
    details,
    h('p', { class: 'small' }, '학생은 Google 계정으로 로그인하지 않습니다. 학생 입장 정보와 수업 자료는 교사 계정 정보와 별도로 처리됩니다.'),
    h('label', { class: 'check', for: 'consent-ok' }, box, h('span', {}, `위 개인정보 수집·이용 안내를 확인했고 동의합니다. (동의서 ${CONSENT_VER}판)`)),
    h('div', { class: 'row' }, go),
    note
  );
}
