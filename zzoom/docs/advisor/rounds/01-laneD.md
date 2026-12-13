# 차례 01 작업 줄 D (C-01-4) 조사 결과와 Q-01-1, Q-01-2 근거

조사일 2026-12-12. 모두 조회만 했고 설정 변경, 게시, 배포, 푸시는 하지 않았다. 비밀값은 적지 않았다.

## 1. 구글 로그인과 맞춤 토큰을 한 브라우저에서 함께 쓰기

**흐름은 가능하다.** 권장 구조는 다음과 같다.

| 단계 | 무엇 | 어느 Firebase 앱 인스턴스 |
|---|---|---|
| 1 | 교사가 구글로 로그인(signInWithPopup 또는 signInWithRedirect)하고 getIdToken()으로 ID 토큰을 받는다 | 기본 앱(이름 없음) 또는 `teacher` 이름 앱 |
| 2 | ID 토큰을 서버 `/api/teacher/session` 에 보낸다. 서버가 검증하고 반 소유권을 확인한다 | 해당 없음(서버) |
| 3 | 서버가 반별 맞춤 토큰(claim cl, rid, role teacher, until)을 준다 | 해당 없음(서버) |
| 4 | 화면이 맞춤 토큰으로 signInWithCustomToken 한다. Firestore 구독은 이 인스턴스로만 한다 | `class` 이름 앱(보조 인스턴스) |

- Firebase Auth 상태는 **앱 인스턴스마다 따로** 저장된다. 한 인스턴스에서 맞춤 토큰으로 로그인하면 그 인스턴스의 구글 로그인 상태는 덮어써진다. 그래서 구글 세션(반 목록, 반 만들기용)과 반별 읽기 세션(Firestore 구독용)을 **두 인스턴스로 나누는 것이 안전하다**. 공식 문서: 여러 앱 인스턴스 초기화(https://firebase.google.com/docs/web/setup#multiple-projects 의 initializeApp(config, name)), 맞춤 토큰(https://firebase.google.com/docs/auth/admin/create-custom-tokens).
- 쭘이 이미 같은 방식을 쓴다. `AIroom/public/zzoom/api.js:146` 에서 `initializeApp(cfg, 'zzoom')` 이름 앱을 만들고, `:176` 에서 그 인스턴스로 signInWithCustomToken 한다. 수업 앱은 이름을 `class` 로 두어 쭘과 같은 도메인에 있지 않더라도 겹치지 않게 한다.
- 학생은 구글 로그인이 없으므로 `class` 인스턴스 하나만 쓴다.
- 맞춤 토큰 로그인은 Firebase Auth 사용자 레코드(uid)를 만든다. uid 에 학생 번호나 별명을 넣지 말고 반 id와 무작위 값으로 만든다(쭘의 cid 방식).

**서버에서 ID 토큰을 서비스 계정 없이 검증하는 법**(공식: https://firebase.google.com/docs/auth/admin/verify-id-tokens 의 "Verify ID tokens using a third-party JWT library")

1. 공개 인증서를 받는다: `https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com` (응답의 Cache-Control max-age 동안 캐시).
2. 머리글 alg 가 RS256, kid 가 위 인증서 목록에 있는지 본다.
3. 본문: aud 는 `airoom-ebce3`, iss 는 `https://securetoken.google.com/airoom-ebce3`, exp 는 미래, iat 와 auth_time 은 과거, sub 는 비어 있지 않음.
4. 수업 앱에 맞게 하나 더: `firebase.sign_in_provider` 가 `google.com` 인지 확인한다(맞춤 토큰으로 받은 ID 토큰으로 교사 API를 부르지 못하게).
- Node 기본 `crypto.createVerify('RSA-SHA256')` 와 x509 인증서로 충분하다. 쭘 `lib/zzoom/gcp.js` 는 서비스 계정으로 **서명**(맞춤 토큰 발급, REST 호출)만 하고 ID 토큰 검증 코드는 없다(검색 결과 없음). 새로 만든다.
- 한계: 이 방식은 **토큰 취소(revoke) 여부를 보지 못한다**. 취소 확인이 필요하면 서비스 계정으로 accounts:lookup 을 불러 tokensValidAfterTime 과 비교해야 한다(공식: https://firebase.google.com/docs/auth/admin/manage-sessions). 맞춤 토큰 발급에는 어차피 서비스 계정이 필요하므로, 서비스 계정 등록 뒤에는 이 확인도 넣을 수 있다.

## 2. 배포 설정 (Q-01-1)

| 항목 | zzoom-class | a-iroom |
|---|---|---|
| Vercel 팀 | kwon's projects (`kwons-projects-3ce5bb87`) | 같은 팀 |
| 프레임워크 | Express, 빌드 명령 없음 | Express |
| Node 설정 | 프로젝트 설정 26.x, package.json engines 22.x(engines 가 우선) | 24.x |
| 함수 지역 | vercel.json `regions: ["icn1"]`. `/api/health` 응답 region icn1 확인함 | icn1 |
| Git 연결 | kwonjungu/zzoom (main) | kwonjungu/AIroom |

- **두 프로젝트는 같은 팀이다.** Vercel 사용량 한도는 팀(계정) 단위로 세므로, 별도 프로젝트라고 무료 한도가 따로 생기지 않는다. 어드바이저 D-01-7 의 지적이 맞다. 설계서 8장의 "함수 호출 수를 따로 센다"는 문장은 고쳐야 한다.
- 팀 요금제(Hobby 또는 Pro)는 CLI 로 조회하지 못했다(`vercel api /v2/teams/...` 응답 없음). 2026-11-26 무료 한도 경고를 받은 기록(설계서 8장)으로 보아 Hobby 일 가능성이 크지만 확인되지 않았다. 사용자에게 Vercel 대시보드 Settings, Billing 에서 확인을 받아야 한다.
- 참고: `vercel project inspect` 의 "Sandbox Region iad1" 은 Vercel Sandbox 기능 설정이고 함수 지역과 무관하다.

## 3. Firebase 요금제 (Q-01-1)

- `gcloud billing projects describe airoom-ebce3` 결과 **결제 사용(billingEnabled True)**, 즉 **Blaze(종량제)** 다. 결제 계정 번호는 적지 않는다.
- Blaze 에서도 Firestore 무료 할당(하루 읽기 5만, 쓰기 2만, 삭제 2만)은 **프로젝트 전체에 한 번** 적용된다(https://firebase.google.com/docs/firestore/pricing). 무료 할당은 `(default)` 데이터베이스에만 붙는다고 안내되어 있으므로, 이 프로젝트의 `kwon` 과 `zzoom` 데이터베이스는 **읽기마다 과금될 수 있다**. 정확한 적용은 1단계에서 GCP 결제 보고서(SKU 별)로 확인해야 한다.
- 어드바이저 계산(함께 그리기 2,000획을 31명이 구독하면 약 62,000건 읽기)은 이 조건에서 그대로 비용이 된다.

## 4. 규칙 게시본과 로컬 파일 비교 (Q-01-2)

Rules API(`projects.releases`, `rulesets` GET)로 게시본을 받아 메모리에서만 비교했다. 파일로 저장하지 않았다.

| 게시 대상 | 게시 시각(UTC) | 일치하는 로컬 파일 | 차이 |
|---|---|---|---|
| Firestore DB `kwon` | 2026-11-30 04:31 | `docs/meeting-2026-11-25/publish/firestore.publish+lock.rules` | 머리말 주석만 다름(게시본 10줄, 로컬 8줄, 모두 주석). 규칙 본문은 같다 |
| Firestore DB `zzoom` | 2026-11-26 04:53 | `firestore.zzoom.rules` | 게시 방법을 적은 주석 1줄만 다름 |
| Storage(기본 버킷) | 2026-11-26 00:07 | `storage.rules` | 같음 |

- **중요한 사실**: Firestore 규칙은 **데이터베이스마다 따로 게시**된다. 저장소 맨 위 `firestore.rules` 는 `kwon` 게시본과 다르다(옛 급식일지 규칙, 게시되어 있지 않음). 수업 앱이 쓰는 `zzoom` 데이터베이스의 규칙은 38줄짜리 `firestore.zzoom.rules` 하나뿐이다.
- 따라서 설계서와 CLAUDE.md 의 "AIroom firestore.rules 와 합친 전체본을 게시" 는 틀렸다. 수업 규칙은 **`firestore.zzoom.rules`(zzoom DB 게시본)에 class_ 블록을 더한 합본**을 zzoom DB 에만 게시하면 된다. `kwon` DB 는 건드리지 않는다.
- Storage 는 버킷 하나를 백암이와 쭘이 함께 쓰고, 규칙도 하나다. 어드바이저 D-01-5 대로 `storage.rules:24-34` 의 `notZz(top)` 가 수업 경로를 제외하지 않으므로, 수업 경로(예: `class/`)를 쓰려면 그 함수에 제외를 더한 합본이 필요하다.

## 5. 규칙 합본 게시와 되돌리기 절차 (초안, 실행하지 않음)

**게시 전**
1. 게시 직전 게시본을 다시 받아(Rules API GET) 로컬 원본(`firestore.zzoom.rules`, `storage.rules`)과 본문이 같은지 확인한다. 다르면 멈추고 사용자에게 알린다.
2. 합본을 만든다. zzoom DB: `firestore.zzoom.rules` 그대로 + `match /class_rooms/...`, `match /class_lessons/...` 블록 추가. Storage: `notZz` 에 수업 경로 제외 + 수업 경로 블록 추가. 합본 원고는 zzoom 저장소 `rules/` 에 두고, 쭘 쪽 문장은 한 글자도 바꾸지 않았음을 diff 로 보인다.
3. Firebase 규칙 에뮬레이터로 시험한다. 쭘 기존 시험이 통과하고, 수업 시험(학생이 남의 mine, people, subs 를 못 읽음)도 통과해야 한다.
4. 되돌리기 준비: 지금 게시본의 ruleset 이름을 기록한다(zzoom DB `7d72669a…`, Storage `98bd9ac9…`).

**게시**
5. 임시 폴더에 `firebase.json` 을 두고 `{"firestore":[{"database":"zzoom","rules":"<합본>"}]}` 로 `firebase deploy --only firestore:zzoom --project airoom-ebce3` 한다. Storage 는 따로 `--only storage`. `kwon` 은 대상에 넣지 않는다.
6. 게시 뒤 쭘 운영 주소에서 회의 입장과 판서가 되는지, 수업 앱에서 읽기가 되는지 바로 확인한다.

**되돌리기**
7. 문제가 생기면 Rules API 의 releases PATCH 로 해당 release(`cloud.firestore/zzoom`, `firebase.storage/airoom-ebce3.firebasestorage.app`)의 rulesetName 을 4번에서 기록한 이전 ruleset 으로 되돌린다. 이전 ruleset 은 지워지지 않고 남아 있으므로 몇 초 안에 돌아간다. 콘솔 규칙 탭의 이전 버전 보기로도 같은 일을 할 수 있다.

## 6. 미완료 설정 (Q-01-3, 상태만)

| 설정 | 상태 |
|---|---|
| Vercel zzoom-class 의 FIREBASE_SERVICE_ACCOUNT | **미완료**(등록 안 됨) |
| Firebase Auth 구글 제공자 | **미완료**(켜진 제공자 없음) |
| Firebase Auth 승인 도메인 zzoom-class.vercel.app | 완료 |
| 그 밖의 환경변수(FIREBASE_ 웹 설정 6개, KV_REST_API_URL/TOKEN, CLASS_CODE_SECRET) | 완료 |

## 범위 밖에서 본 것
- Vercel 프로젝트 Node 설정(26.x)과 package.json engines(22.x)가 다르다. engines 가 이기지만 한쪽으로 맞추는 편이 헷갈리지 않는다.
