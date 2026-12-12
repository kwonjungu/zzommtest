# 쭘 수업 (zzoom-class) — 작업 지침

하이러닝(경기도교육청, 2027년 2월 종료)을 대신할 실시간 수업 소통과 모니터링 앱. AIroom 저장소의 쭘 회의 앱(`/zzoom`)에서 필요한 부분만 복사해 따로 운영한다.
설계서 `docs/DESIGN.md`, 이어받기 `docs/HANDOFF.md`, 어드바이저 위임 `docs/advisor/ADVISOR-BRIEF.md`.

## 고정 세팅 (사용자 결정 2026-12-12 — 바꾸지 말 것)

| 항목 | 값 | 까닭 |
|---|---|---|
| 저장소 | GitHub `kwonjungu/zzoom-class`(비공개) | AIroom 과 분리 |
| 배포 | 새 Vercel 프로젝트 `zzoom-class`, 함수 지역 **서울 icn1**(`vercel.json` regions) | 지연을 최대한 줄이기 위해 |
| 실시간 DB | AIroom 과 **같은** Firebase 프로젝트의 Firestore DB `zzoom`(asia-northeast3 서울). 모음 이름은 `class_` 로 시작 | 쭘 것을 같이 쓴다 |
| 비밀 저장 | AIroom 과 **같은** Upstash Redis. 키는 모두 `class:` 접두사 | 쭘 키와 섞이지 않게 |
| 교사 확인 | 구글 로그인(Firebase Auth Google 제공자) | 백암이 로그인을 쓸 수 없으므로 |
| 학생 입장 | 반 코드 + 번호(별명). 실명과 이메일 없음 | |
| 쭘 코드 | AIroom 에서 **필요한 것만 복사**. AIroom 의 `lib/zzoom`, `public/zzoom` 은 고치지 않는다 | 쭘 운영 보호 |

## 지켜야 할 것
- 공유 Firestore DB 와 Redis 를 쓰므로 **`zzoom_` 모음과 쭘 Redis 키는 읽지도 쓰지도 않는다.** 정리 작업(purge)은 `class_` 와 `class:` 만 지운다.
- `firestore.rules` 는 AIroom 저장소의 파일이 콘솔에 게시된 것과 같은 DB 를 덮는다. 수업 규칙을 게시할 때는 AIroom 의 쭘 규칙을 지우지 않게 **두 저장소 규칙을 합친 전체본**을 게시한다.
- 쓰기는 모두 서버가 검사한 뒤 한다. 브라우저는 Firestore 읽기만, 비밀은 Redis 에만.
- 학생 개인정보(실명, 학번, 얼굴, 연락처)를 저장하지 않고 외부 AI 에 보내지 않는다.
- 푸시는 사용자가 요청할 때만. 모든 단계는 시험, 독립 감사 2회 연속 통과, 운영 주소 확인 뒤 확정.
- 사용자에게 가는 문서는 한/글(HWPX). 문체는 가운뎃점과 화살표 나열 없이.

## 검사
- `npm test` — `tests/*.test.js`
- 배포 확인: `https://zzoom-class.vercel.app/api/health` 의 `region` 이 `icn1` 인지
