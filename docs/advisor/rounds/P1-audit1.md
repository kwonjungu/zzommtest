# P1 서버 감사 1회차 (feat/phase1, 628e5ff)

## 판정: FAIL

배포 그대로면 학생 접속 표시(heartbeat)와 손들기가 모든 요청에서 404 로 실패한다(F1). 그 밖에 코드 새로 뽑기와 번호 넘기기의 순서 문제로 죽은 줄 알았던 코드가 살아남는 결함(F2, F3)과 탈퇴 처리 누락(F5)이 있다.

검사한 것
- `node --test tests/*.test.js`: 61개 모두 통과. 다만 people 시험은 가짜 guard 를 넣어 돌리므로 F1 을 잡지 못한다.
- `node rules/merge.js`: 합본 작성 성공, 쭘 부분 보존 확인 "같음"(1480자), 합본 6744자.
- `rules/check.js` 는 운영 DB 를 건드릴 수 있어 돌리지 않았다.
- F1 은 실제 `lessons.assertLessonWritable` 을 people 라우터에 넣고 가짜 저장소로 재현했다. heartbeat 와 hand 모두 `404 {"error":"not_found","message":"수업이 없습니다."}` 가 나왔다.

문제없음으로 확인한 것
- 구글 ID 토큰: alg RS256, kid, 서명, aud, iss, exp, iat, auth_time, sub, sign_in_provider google.com 을 모두 본다(lib/google-id.js:30-56).
- 반 주인 확인: rooms 의 좌석 라우트는 ownRoom, lessons 는 ownLesson, strokes 교사 쓰기와 띄우기는 loadLesson 에서 owner 를 견준다.
- 출입증: checkPass 가 매번 권한 문서의 ver 와 sid 를 견주고 24시간 막힘을 본다(lib/auth.js:45-58). /join 도 막힘을 본다. unblock 이 막힘 키를 지운다.
- 코드 원문은 저장하거나 로그에 남기지 않는다. HMAC(CLASS_CODE_SECRET, 'code:'+코드)만 Redis 에 둔다.
- 수업 토큰 until 은 min(지금+1시간, closeAt) 이다(lib/shared/tokens.js).
- Firestore 쓰기 경로는 모두 class_ 로 시작하고, Redis 키는 모두 class: 로 시작한다. 정리 작업은 assertClass 로 한 번 더 막는다.
- 규칙: 학생은 people, access 를 못 읽고, 남의 mine, hands, dm, subs 를 못 읽는다. ver 가 다르면 반과 수업 어느 것도 못 읽고, liveLid 가 다르면 수업 자료를 못 읽는다.
- 교사 개인정보는 화면 이름만 저장한다(구글 토큰의 name, email 은 저장하지 않음). 학생은 별명만 둔다.

---

## F1 (높음, 기능 마비) 접속 표시와 손들기가 운영에서 항상 404

- 위치: server.js:60, lib/people.js:32, lib/people.js:63, lib/people.js:76, lib/lessons.js:38
- 원인: server.js 가 `deps.lessonGuard = lessons.assertLessonWritable` 을 넣는데, 이 함수의 모양은 `(fb, lid, rid, now)` 이다. people 은 `guard(lid, s)` 로 부른다. 그래서 fb 자리에 수업 id 문자열이, lid 자리에 학생 객체가 들어가고, `LID_RE.test(String(학생객체))` 가 거짓이 되어 곧바로 404 를 던진다. strokes 는 `(fb, lid, rid, now)` 로 맞게 부르므로 판서는 괜찮다.
- 실패 장면: 학생이 수업에 들어와도 heartbeat 가 404 라 교사 좌석표에 아무도 접속하지 않은 것으로 보인다. 손들기도 늘 실패한다.
- 고칠 방법: people 에서 `guard(lid, s)` 대신 `guard(fb, lid, s.rid, now())` 로 부르게 하거나, server.js 에서 `(lid, s) => lessons.assertLessonWritable(fb, lid, s.rid, Date.now())` 로 감싸 넣는다. 감쌀 때 rid 를 꼭 넘겨야 다른 반 수업 쓰기가 막힌다. people 시험에 실제 assertLessonWritable 을 넣는 경우를 하나 더한다.

## F2 (중간, 보안) 코드 새로 뽑기를 겹쳐 누르면 옛 코드가 영영 살아남음

- 위치: lib/rooms.js:62-74(mintCode, dropCode), lib/rooms.js:167-173(reissue), lib/rooms.js:174-182(reassign)
- 원인: dropCode 가 `class:roomcodes:<rid>` 에서 지금 해시를 읽어 지우고, mintCode 가 새 해시를 hset 으로 덮는다. 두 요청이 겹치면 A 와 B 가 같은 옛 해시를 지운 뒤 각각 codeA, codeB 를 만들고, 색인 해시에는 나중 것(codeB)만 남는다. codeA 의 `class:code:<hmac>` 키는 학년도 끝까지 남고, 어느 색인에도 없어 다음 새로 뽑기, 탈퇴, 정리 작업 어느 것도 지우지 못한다.
- 실패 장면: 교사가 코드를 잃어버린 학생 때문에 "새로 뽑기"를 두 번 빠르게 누르거나 두 화면에서 누른다. 교사는 마지막 코드만 인쇄하지만, 앞서 나온 코드(다른 사람이 본 화면 등)로도 그 번호 자리에 계속 들어올 수 있다. 번호 넘기기라면 새 학생 자리(새 sid)로 들어와 그 학생의 각자 판서와 쪽지를 볼 수 있다.
- 고칠 방법: 좌석 단위 잠금(예: `class:lock:<rid>:<no>` SET NX EX 10)을 잡고 하거나, 코드 해시를 권한 문서 좌석 항목에 넣어 bumpSeat 트랜잭션 안에서 옛 해시를 꺼내 지우게 한다. 적어도 mintCode 뒤에 `HGET` 으로 다시 읽어 자기 해시가 아니면 자기 코드를 지우는 확인을 둔다.

## F3 (중간, 보안) 번호 넘기기와 새로 뽑기에서 ver 를 먼저 올리고 코드를 나중에 지움

- 위치: lib/rooms.js:167-182
- 원인: `bumpSeat` 로 ver(와 번호 넘기기면 sid)를 바꾼 뒤에야 `dropCode` 로 옛 코드를 지운다. 그 사이에 옛 코드로 /join 하면 바뀐 권한 문서의 새 ver 와 새 sid 로 출입증이 나간다.
- 실패 장면: 번호 넘기기 직후 옛 학생이 같은 순간 다시 입장하면, 새 학생 몫의 sid 로 유효한 출입증과 토큰을 받는다. 이후 새 학생의 mine, dm, hands 를 읽을 수 있다. 창은 수십 ms 로 짧지만, 퇴장시킨 뒤 넘기는 흔한 상황에서 옛 학생은 계속 재시도하고 있을 수 있다.
- 고칠 방법: dropCode 를 bumpSeat 보다 먼저 한다. 또는 /join 에서 출입증을 만든 뒤 코드 키가 아직 있는지 다시 확인한다.

## F4 (중간, 보안) /join 막힘 확인과 좌석 읽기 순서 때문에 퇴장 직후 토큰을 받을 수 있음

- 위치: lib/rooms.js:227-245, lib/rooms.js:183-190(kick)
- 원인: /join 은 막힘 키를 먼저 보고(227) 그다음 권한 문서를 읽는다(232). kick 은 막힘 키를 쓰고 ver 를 올린다. 순서가 "join 막힘 확인, kick 막힘 쓰기, kick ver 올림, join 권한 문서 읽기" 가 되면, 퇴장된 학생이 새 ver 로 출입증과 반 토큰, 수업 토큰을 받는다.
- 실패 장면: 교사가 퇴장을 누르는 순간 학생이 다시 입장 단추를 누른다. 서버 쓰기는 다음 checkPass 에서 막힘으로 거절되지만, Firestore 규칙은 막힘을 모르고 ver 만 보므로 받은 토큰으로 최대 1시간(수업은 closeAt 까지) 반 자료와 수업 판서를 계속 읽는다.
- 고칠 방법: 권한 문서를 읽은 뒤에 막힘을 한 번 더 확인하거나, 출입증을 만든 직후 막힘 키를 다시 보고 있으면 출입증 키를 지우고 403 을 준다.

## F5 (중간, 개인정보) 탈퇴가 설계서대로 지우지 않음

- 위치: lib/rooms.js:98-112
- 원인: 설계서 5-1(129행)은 탈퇴 때 "반과 반 자료, 동의 기록, Firebase 인증 기록" 을 지운다고 했다. 코드는 반 문서, 권한 문서, 좌석, 코드 색인, 동의 기록만 지운다. 빠진 것은 Firebase 인증 기록(구글 이메일, 이름, 사진 주소), 반 아래 notices, tasks, dm, quizzes 하위 모음, class_lessons 수업과 그 하위 모음이다. 반 문서를 먼저 지워 버리므로 정리 작업(purge 의 createdAt 질의)도 그 반 하위 모음을 다시 찾지 못한다.
- 실패 장면: 교사가 탈퇴해도 구글 이메일이 Firebase 인증에 남는다. 반 하위 모음(2단계에서 생기는 쪽지 등)은 영영 남는다. 수업 자료는 30일 정리로만 지워진다.
- 고칠 방법: 탈퇴 때 반 id 와 수업 id 를 정리 대기열(class:purge)에 넣고 반 문서는 정리 작업이 마지막에 지우게 한다(purgeRoom 순서 그대로). 인증 기록은 Identity Toolkit `accounts:delete`(서비스 계정)로 지운다. 바로 못 하면 동의 화면과 보고서에 한계를 적는다.

## F6 (중간, 동의) 동의 판 번호가 바뀐 뒤에도 반 운영 라우트가 그대로 열림

- 위치: lib/auth.js:33-43(ownRoom), lib/rooms.js:146-196, lib/lessons.js:79, 106, 134, 147, lib/strokes.js:110-123
- 원인: 동의 확인(requireConsent)은 GET /rooms 와 POST /rooms 에만 있다. 반 토큰, 좌석 바꾸기, 수업 열기와 상태, 수업 토큰, 판서는 동의 여부를 보지 않는다.
- 실패 장면: CONSENT_VER 를 2로 올려도, 화면을 거치지 않고 API 를 부르거나 열린 화면을 계속 쓰는 교사는 새 동의 없이 수업을 연다. 설계서 5-1 의 "판 번호를 올려 다음 로그인 때 다시 받는다" 가 서버에서 지켜지지 않는다.
- 고칠 방법: ownRoom(과 lessons 의 ownLesson, strokes 의 교사 쪽)에서 `class_teachers/{uid}` 의 consentVer 를 함께 본다. 읽기 1건이 늘어나는 것이 부담이면 반 토큰과 수업 열기에만이라도 건다.

## F7 (낮음, 개인정보와 보관) 정리 작업이 각자 쪽 세대 문서를 지우지 않음

- 위치: lib/purge.js:96-104, lib/strokes.js:95
- 원인: strokes 는 각자 쪽 지우기 세대를 `class_lessons/{lid}/mine/{sid}/pages/p<쪽>` 에 쓴다. purgeLesson 의 mine 단계는 `mine/{sid}/strokes` 만 지우고 `mine/{sid}/pages` 는 지우지 않은 채 부모 mine 문서를 지운다. 부모가 사라지면 이 문서들은 다시 찾을 길이 없다.
- 실패 장면: 30일 뒤 수업을 지워도 각자 쪽을 지운 적이 있는 학생마다 pages 문서가 영영 남는다(내용은 epoch 와 시각뿐이지만 보관 기간 약속을 어긴다).
- 고칠 방법: mine 단계에서 sid 마다 `mine/${sid}/pages` 도 removeCollection 한다.

## F8 (낮음, 기능) 규칙에 각자 쪽 세대 경로가 없음

- 위치: rules/firestore.class.rules:92-96, lib/strokes.js:95
- 원인: `mine/{sid}` 아래에 strokes 규칙만 있고 pages 규칙이 없다. 학생 본인과 교사 모두 `mine/{sid}/pages/p<쪽>` 을 읽지 못한다.
- 실패 장면: 학생이 각자 쪽을 지운 뒤 새로고침하면 지금 세대를 알 수 없어 첫 선이 stale_epoch 로 거절된다(응답에 epoch 가 실려 다시 맞출 수는 있다). 교사 화면도 학생 쪽 세대를 모른다.
- 고칠 방법: `match /pages/{p} { allow read: if clLTeacher() || clLMe(sid); allow write: if false; }` 를 mine/{sid} 안에 더한다.

## F9 (낮음, 남용) 틀린 코드 IP 제한을 동시 요청으로 넘을 수 있고, 기기 제한은 헤더를 빼면 없음

- 위치: lib/rooms.js:216-225, lib/rooms.js:42
- 원인: 틀린 코드 수를 먼저 GET 으로 보고(216) 틀린 뒤에 INCR 한다(222). 한꺼번에 수백 개를 보내면 모두 30 미만으로 읽힌다. 기기 제한은 X-Device-Id 가 있을 때만 걸리고 값도 요청자가 정한다. IP 는 X-Forwarded-For 첫 값을 그대로 믿는다(Vercel 은 이 머리를 덮어쓰므로 Vercel 에서는 괜찮지만 다른 곳에 올리면 위조된다).
- 실패 장면: 한 IP 에서 분당 30회를 크게 넘는 코드 시도가 된다. 코드 공간(31의 8제곱)이 커서 당장 뚫리지는 않지만 제한 약속(분당 30)이 지켜지지 않는다.
- 고칠 방법: 코드를 보기 전에 incrEx 로 시도를 먼저 세고, 맞는 코드면 한 번 되돌린다(DECR). 기기 제한은 머리가 없으면 IP 로 대신 센다. IP 는 `req.ip`(trust proxy) 또는 `x-real-ip` 를 쓴다.

## F10 (낮음, 비용) /refresh 에 횟수 제한이 없음

- 위치: lib/rooms.js:253-257
- 원인: 유효한 출입증만 있으면 /refresh 를 무한히 부를 수 있다. 한 번마다 Redis 2건, Firestore 1~2건 읽기, RS256 서명 1~2회, 그리고 맞춤 토큰마다 새 uid(`cl_`+무작위)라 로그인할 때마다 Firebase 인증 사용자가 하나씩 쌓인다.
- 실패 장면: 학생 한 명이 장난으로 새로고침 스크립트를 돌리면 서명 CPU, Firestore 읽기, 인증 사용자 수가 함께 늘어난다.
- 고칠 방법: /lessons/:lid/token 처럼 `rid:no` 기준 분당 10회 제한을 건다. 인증 사용자가 쌓이는 문제는 uid 를 sid 기반(예: `cl_` + sid 해시)으로 고정하는 방안을 검토한다(번호나 별명은 넣지 않는 원칙은 지킴).

## F11 (낮음, 서버 오류 처리) 몇 곳의 오류가 엉뚱한 응답이 됨

- lib/lessons.js:140: 닫기 트랜잭션 안에서 수업 문서가 그 사이 지워졌으면 `l.status` 에서 TypeError 가 나 500 이 된다. `if (!l) return;` 을 둔다.
- lib/rooms.js:200-208: 반 토큰 약속(promise)을 먼저 만들고 수업 문서를 기다린다. 서비스 계정 설정이 깨져 토큰 만들기가 먼저 실패하면, 그 약속은 처리되지 않은 채로 남아 Node 22 에서 unhandledRejection 으로 함수가 죽을 수 있다. 두 일을 `await` 순서대로 하거나 `Promise.all` 로 묶는다.
- lessons 와 people 라우터는 ClassError 가 아닌 오류(구글 API 409, 503 등)를 next 로 넘기는데, 그 오류가 뒤에 붙은 strokes 라우터의 오류 처리기로 들어가 "판서를 저장하지 못했습니다" 500 으로 바뀐다. 다시 시도해도 될 503 이 500 이 되고 문구도 틀린다. server.js 끝에 공통 오류 처리기를 하나 두고 각 라우터의 처리기는 자기 오류만 다루게 한다.
- lib/auth.js:13-17: 구글 API 오류는 code 가 있어(gcp_error 등) 메시지 원문("Google API POST 409 ...")이 그대로 응답에 나간다. 내부 경로가 보일 수 있으니 5xx 는 일반 문구로 바꾼다.

## F12 (낮음, 남용) 모르는 kid 로 구글 인증서를 매번 다시 받게 할 수 있음

- 위치: lib/google-id.js:41-45
- 원인: 토큰의 kid 가 목록에 없으면 캐시를 버리고 다시 받는다. 서명 확인 전이라 아무나 가짜 kid 를 넣어 요청마다 구글로 나가는 호출을 만들 수 있다.
- 고칠 방법: 다시 받기는 예컨대 60초에 한 번으로 묶는다.

## 참고(결함은 아님, 확인 바람)

- 설계서 6장 class_teachers 의 "1년 안 쓰면 지움" 은 정리 작업에 아직 없다.
- shown 사본에 `from: sid` 가 들어가 반 학생 모두가 띄운 학생의 sid 를 본다. sid 만으로는 토큰을 만들 수 없어 바로 위험하지는 않다.
- 교사 수업 토큰은 닫힌 수업에는 나오지 않는다(lessons.js:150). 규칙 주석의 "교사는 끝난 수업도 돌아볼 수 있다" 와 맞지 않으니 의도를 정한다.
