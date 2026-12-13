# P1 감사 1차 고침 — 작업 줄 K

브랜치 feat/phase1, 커밋하지 않음. 규칙은 게시하지 않았다(합본만 다시 만들고 Rules API 시험 엔드포인트로 확인).

## 고친 것

| 감사 | 고친 곳 | 내용 |
|---|---|---|
| F1 | lib/people.js | 문지기 모양을 `guard(fb, lid, rid, now)` 하나로 통일. 주입이 없으면 lessons.assertLessonWritable 을 그대로 쓴다(따로 만든 기본 문지기는 지움). heartbeat 와 손들기가 실제 문지기로 돈다 |
| F6 | lib/lessons.js, lib/strokes.js | `assertConsent(fb, uid)` 를 lessons 에 두고(CONSENT_VER 는 rooms.js 단일 기준, 늦게 불러 순환 피함) 수업 열기, 상태, 닫기, 교사 토큰, 교사 판서 쓰기에서 확인. 판 번호가 다르면 403 consent_required |
| F7 | lib/purge.js | mine 단계에서 sid 마다 `mine/{sid}/pages` 도 지움 |
| F8 | rules/firestore.class.rules | `mine/{sid}/pages/{p}` 읽기(교사, 본인) 추가. `node rules/merge.js` 로 합본 다시 만듦(쭘 부분 같음 1,480자, 합본 6,863자), `node rules/check.js` 44개 실패 0 |
| F11 | lib/lessons.js, lib/strokes.js, server.js | 닫기 트랜잭션에서 수업 문서가 없으면 그냥 끝냄. strokes 처리기는 ClassError 만 답하고 나머지는 넘김('판서를 저장하지 못했습니다'로 바꾸지 않음). server.js 에 공통 오류 처리기 `errorHandler`(ClassError 는 status 와 code, 잘못된 JSON 400, 너무 큼 413, 저장소 장애는 503 일반 문구, 그 밖 500 일반 문구, 원문 노출 없음). 정리 작업 실패 응답에서도 원문을 뺌 |
| 참고 | lib/lessons.js | 교사 수업 토큰은 닫힌 수업에도 나온다(돌아보기). until 을 닫힘 시각으로 자르지 않고 1시간. 자동 닫기 시각이 지난 수업이면 그 자리에서 닫아 두고 `review: true` |
| 추가 | lib/lessons.js | 쪽 번호를 판서 기준에 맞춰 1부터로 통일(열 때 page 1, 상태 바꾸기는 1~200) |

server.js 의 `mountApi(deps, target)` 가 조립할 앱을 받게 바꾸고 `errorHandler` 를 내보낸다(시험에서 같은 조립을 쓰려고).

## 시험

- `node --test tests/*.test.js`: tests 76, pass 76, fail 0
- 새 tests/server.test.js(4개): mountApi 로 실제 조립(실제 auth 와 실제 assertLessonWritable, 가짜 구글 검증과 저장소). 동의, 반, 코드 입장, 수업 열기(page 1), heartbeat, 손들기, sendBeacon 모양, 교사와 학생 판서, 퇴장 뒤 쓰기 거절, 닫기 뒤 쓰기 409, 교사 돌아보기 토큰, 3시간 자동 닫기, 공통 오류 처리기의 원문 숨김, 잘못된 JSON 400
- people.test.js: 실제 assertLessonWritable 주입(다른 반 403, liveLid 비면 409), 주입 문지기가 (fb, lid, rid, now) 로 불리는지
- lessons.test.js: 동의 판 번호 틀리면 교사 쓰기 넷 403, 닫힌 수업과 자동 닫기 지난 수업의 교사 돌아보기 토큰, 쪽 0 거절과 201 거절
- strokes.test.js: 동의 없는 교사 판서 403, 학생은 영향 없음
- purge.test.js: mine/{sid}/pages 문서를 넣어 둠. 고치기 전 코드로 돌리면 실패, 고친 뒤 통과를 확인

## 넘길 것

- **scripts/sim30.js 가 지금 모든 요청에서 실패한다**(내 고칠 범위 밖). 기본 문지기가 실제 assertLessonWritable 이 되어 권한 문서 `class_rooms/{rid}/access/now` 의 liveLid 를 보는데, 흉내 스크립트는 권한 문서를 만들지 않는다. 준비 단계에 `fb.set(\`class_rooms/${RID}/access/now\`, { liveLid: LID, seats: {} })` 한 줄을 더하면 된다.
- rules/check.js 에 각자 쪽 세대(mine/{sid}/pages) 읽기 시험(본인 ALLOW, 남 DENY)을 더하면 좋다(내 범위 밖).
- 화면(public/): 수업 문서 page 가 이제 1부터다. 화면이 0 을 첫 쪽으로 다루거나 상태 바꾸기에 0 을 보내면 400 bad_page 가 난다. 교사 토큰 응답에 `status`, `review` 가 더해졌다(닫힌 수업이면 화면이 읽기 전용으로 열면 된다). 교사 쓰기는 동의 판 번호가 다르면 403 consent_required 가 오므로 동의 화면으로 돌려보내야 한다.
- auth.js 와 rooms.js(줄 J)의 wrap 은 자기 sendErr 로 답하므로 공통 처리기까지 오지 않는다. 두 곳의 5xx 문구도 이미 원문을 숨긴다.
