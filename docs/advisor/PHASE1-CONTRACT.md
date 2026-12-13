# 1단계 병렬 작업 계약 (실행자 Opus 작업 줄 공통)

기준: docs/DESIGN.md 5차 초안(5-1 교사, 5-2 학생 코드, 5-3 권한 문서, 6장 경로, 7-1 판서, 7-4 좌석표, 9장 보안, 12-1). 브랜치 feat/phase1. **자기 줄의 파일만 만들고 고친다.** 커밋, 푸시, 배포, 규칙 게시 금지(실행자가 합친 뒤 한다). 공통 파일(lib/shared/*, server.js, package.json)은 고치지 말고 필요하면 보고에 적는다.

## 공통 바탕(이미 있음)
- lib/shared/util.js: fail/check(ClassError), hmac, newRid/newLid/newSid/newId, *_RE, 학생 코드 newCode/normCode/CODE_RE/showCode, str/clamp
- lib/shared/redis.js: K(키 이름 모음, class: 접두사 강제), incrEx(분 단위 속도 장부), createRedisFromEnv
- lib/shared/fb.js + gcp.js: 저장 어댑터(get/set/update/delete/list/query/batch/runTransaction/createCustomToken/storage). 경로는 'class_rooms/<rid>/seats/<no>' 처럼 슬래시
- lib/shared/tokens.js: claimsFor, issueToken
- 시험 가짜: tests/fakes/fake-fb.js(createFakeFb), tests/fakes/fake-redis.js(createFakeRedis, Lua 는 fengari 로 실제 실행)
- 시험 실행: `node --test tests/*.test.js` (node:test, 외부 서버 없이)

## 모듈 모양
각 서버 모듈은 `module.exports = { createRouter }`, `createRouter({ fb, redis, auth, now = Date.now, env = process.env })` 가 express.Router 를 돌려준다. 실행자가 server.js 에서 `/api` 아래에 차례로 붙인다. 라우터 안에서 express.json({limit:'256kb'}) 을 쓴다. 오류는 ClassError 를 잡아 `{error: code, message}` 와 status 로 응답(각 모듈에 wrap 도우미를 둬도 된다).

`auth`(줄 B 가 lib/auth.js 로 만듦, 다른 줄은 아래 모양만 믿고 시험에서는 tests/fakes/fake-auth.js 를 쓴다):
- `auth.teacher()` 미들웨어: 헤더 `Authorization: Bearer <구글 ID 토큰>` 검증 후 `req.teacher = { uid }`
- `auth.ownRoom()` 미들웨어(teacher 뒤): `:rid` 반의 주인인지 확인, `req.room = 반 문서`
- `auth.student()` 미들웨어: 헤더 `X-Class-Pass: <pt>` 검증(Redis class:pt:<sha256>, 권한 문서 ver 일치, 막힘 아님) 후 `req.student = { rid, no, sid, ver }`
- 시험용 tests/fakes/fake-auth.js(실행자가 이미 만듦): 헤더 `X-Test-Teacher: <uid>` 와 `X-Test-Student: <rid>:<no>:<sid>:<ver>` 를 그대로 믿는다. ownRoom 은 fb 의 class_rooms/<rid>.owner 와 uid 를 비교한다

## 데이터(설계서 6장, 바꾸지 말 것)
- class_teachers/{uid}: {name, consentVer, consentAt, lastLoginAt}
- class_rooms/{rid}: {name, owner(uid), seats(학생 수), settings:{personalDevices:false}, createdAt}
- class_rooms/{rid}/access/now: {liveLid: ''|lid, seats: {"1": {ver, sid}, ...}}  — 서버만 씀, 규칙만 읽음
- class_rooms/{rid}/seats/{no}: {nick, lastJoinAt, blockedUntil}
- class_lessons/{lid}: {rid, status:'ready'|'live'|'ended', page, locks:{draw,chat}, attention, shownSid, mode:'shared'|'mine', openedAt, closeAt(openedAt+3h), closedAt}
- class_lessons/{lid}/people/{no}, strokes/{id}, mine/{sid}/strokes/{id}, shown/{id}, chat/{id}, hands/{sid}
- Redis: K.code(hmac) → {rid,no,ver}, K.pt(sha256(pt)) → {rid,no,sid,ver,at}, K.block(rid,no) 24시간

## 작업 줄
| 줄 | 파일(이것만) | 하는 일 |
|---|---|---|
| B | lib/auth.js, lib/google-id.js, lib/rooms.js, tests/rooms.test.js, tests/google-id.test.js | 구글 ID 토큰 검증(공개 인증서, aud/iss/exp/kid, sign_in_provider google.com; 인증서 fetch 는 주입 가능하게), 동의 기록(/teacher/session, /teacher/consent, DELETE /teacher), 반 만들기(학생 칸 합계 30), 코드 발급(원문은 응답에서 한 번만), /join(틀린 코드 IP 분당 30, 맞는 코드 IP 분당 400, 기기 분당 10, 429 Retry-After, 막힘이면 403+풀리는 시각), reissue/reassign/kick/unblock, /refresh(반 토큰과 진행 수업 있으면 수업 토큰) |
| C | lib/lessons.js, tests/lessons.test.js | 수업 열기(반당 진행 하나, liveLid 설정), 상태 바꾸기(page, locks, attention, mode, shown), 닫기(liveLid 비움, status ended), 3시간 자동 닫기(서버 쓰기 거절 + closeAt), 교사 수업 토큰 발급 |
| D | lib/strokes.js, lib/shapes.js, public/shapes.js, public/draw.js, tests/strokes.test.js | 판서 저장: 펜 획과 도형 6종 검사(설계 7-1, 좌표 0~1, 색 팔레트), 함께와 각자 장부 분리(쪽 2,000, 사람 쪽 300, 각자 번호 쪽 300, 수업 2만), 초당 3번, 지우기, 띄우기 사본(shown, 300개 상한). 화면 판서 모듈(perfect-freehand vendor, 도형 미리보기, 모눈 맞춤, Shift 와 두 손가락 정형) |
| E | lib/people.js, public/seats.js, tests/people.test.js, scripts/sim30.js | heartbeat(분당 6, 이탈과 복귀, 나가기 sendBeacon), people 문서, 좌석표 화면 모듈(상태 모양, 붉은 점, 손들기), 30명 흉내 스크립트(가짜 저장소로 호출 수와 읽기 수 측정) |
| F | public/index.html, public/app.js, public/api.js, public/style.css, public/teacher.js, public/student.js, public/consent.js | 화면: 첫 화면(교사, 학생 갈림), 동의 화면(5-1 표 그대로), 구글 로그인(Firebase 웹 SDK, 앱 둘: 기본=구글, 'class'=맞춤 토큰), 반 목록과 만들기, 코드 카드 인쇄(QR), 학생 코드 입장과 별명, 수업 화면 틀(판서 자리, 좌석표 자리 — D, E 모듈을 import 만), 공용 기기 sessionStorage. DESIGN.md 11-1(Action Blue 하나, Pretendard, 학생 56px 단추). Firebase 웹 설정은 GET /api/config 로 받는다고 가정 |
| G | rules/firestore.class.rules, rules/merge.js, rules/storage.class.patch.md, lib/purge.js, tests/purge.test.js, tests/rules.test.md | class_ 규칙(권한 문서 get 한 번, 6장 읽는 사람 표), AIroom firestore.zzoom.rules 와 합본 만드는 스크립트(게시 안 함), Storage notZz 수정안(문서만), 정리 작업(수업 30일, 반 학년도 끝, mine/{sid} 중첩, 단계와 위치 기록 이어 하기, class_ 와 class: 만) 시험, 규칙 시험표 |

## 끝나는 기준
자기 시험 통과(`node --test tests/<자기>.test.js`), 다른 줄 파일 안 건드림, docs/advisor/rounds/P1-<줄>.md 에 만든 것, 시험 출력 요약, 실행자가 server.js 에 붙일 방법, 막힌 점을 적는다. 문체: 가운뎃점과 화살표 나열 금지(주석 포함은 자유).
