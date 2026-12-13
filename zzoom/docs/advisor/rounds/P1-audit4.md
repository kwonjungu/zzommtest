# P1 감사 4회차 (feat/phase1, 48682c3)

## 판정: PASS

3차 결함 D1 과 L1~L5 는 코드를 읽어 다시 확인했을 때 모두 고쳐졌다. L5 는 화면 쪽만 고쳐 서명이 절반 이하로 줄었고 서버 쪽 선택은 남았는데, 3차에서도 낮음이었으므로 결함으로 세지 않는다. 운영 Firestore 와 Upstash 에서만 드러나는 조건(복합 색인, 트랜잭션 순서, 500개 상한, 문서 1 MiB, 값 형식, Upstash 의 JSON 자동 해석, EVAL 인자 형식)을 다시 훑었고, 교사 인증과 주인 확인과 동의, 학생 출입증, 다른 반과 다른 수업 쓰기, 닫기와 3시간 자동 닫기, 코드 원문, 접두사, 규칙 격리, 화면과 서버 맞물림에서 중간 이상 결함을 찾지 못했다. 새로 찾은 것은 낮음 두 건이다.

검사한 것
- `node --test tests/*.test.js`: 86개 모두 통과(3차 81개에서 색인 검사 시험 2개, D1, L2, L3, L4 시험이 더해짐)
- `node rules/merge.js`: 합본 작성 성공, 쭘 부분 보존 "같음"(1480자), 합본 6863자
- `node scripts/sim30.js`: 서버 호출 1410번 모두 성공(429 0, 그 밖 0). "요청당 2" 문구는 그대로다(문구만의 문제, 2차부터 적어 둠)
- `rules/check.js` 는 지시대로 돌리지 않았다
- 임시 시험은 만들지 않았다. 바뀐 곳이 작아 코드 읽기와 저장소 시험으로 충분했다

## 3차 결함 다시 확인

| 번호 | 내용 | 판정 | 확인한 곳과 방법 |
|---|---|---|---|
| D1 | 쪽 지우기와 띄우기 질의가 복합 색인을 요구 | 고쳐짐 | lib/strokes.js:225 쪽 지우기, 240 띄우기 모두 `where page ==` 하나만 묻고 limit 4000. 세대 거르기(226, 241)와 at 정렬(242)은 코드에서 한다. 단일 필드 같음 조건이라 자동 색인으로 돈다. tests/indexes.test.js 가 lib/ 의 모든 `.query(` 호출을 찾아 조건 둘 이상이나 다른 필드 정렬이 있으면 실패하게 했고, 검사기 자체가 복합 질의 예시를 잡는지도 본다. 지금 lib/ 의 질의 9개(purge.js 179, 185, 187, 189, rooms.js 58, 72, 140, strokes.js 225, 240)는 모두 조건 하나다. 화면 구독(public/lesson.js:107 `page ==` 하나, 118, 157, 160, 161 조건 없음)도 색인이 필요 없다 |
| L1 | 동의 화면이 "수업 열기" 에서 반 목록으로 덮임 | 고쳐짐 | public/teacher.js 의 startLesson catch 가 `consent_required` 이면 그대로 끝난다. 열린 수업을 openLesson 에 보관하고 동의 처리기가 그 cleanup 을 먼저 불러 수업 구독과 좌석표 15초 타이머(lesson.js:165, 189)를 정리한다. 수업을 나가면 onExit 이 openLesson 을 비운다 |
| L2 | 정리 작업이 판서 장부를 틀린 이름으로 지움 | 고쳐짐 | lib/purge.js:111 이 `K.strokes(lid,'count')`, `K.strokes(lid,'person')` 을 지운다. lib/strokes.js:93 ledger 와 같다. tests/purge.test.js:50-60 이 두 해시가 비었는지 본다 |
| L3 | 1년 안 쓴 교사를 지우는 코드가 없음 | 고쳐짐 | lib/purge.js:179 `class_teachers where lastLoginAt < now - 365일`(단일 필드 범위, 색인 필요 없음, limit 50), 찾은 교사마다 lib/rooms.js:57 withdrawTeacher(탈퇴 단추와 같은 함수: 코드 색인 지움, 모든 좌석 ver 올림, liveLid 비움, 반 주인 비움, 반과 수업 대기열, 동의 기록 삭제, 인증 기록 삭제). lastLoginAt 은 동의(rooms.js:163)와 매 로그인(153)에 적히고 화면은 로그인마다 /teacher/session 을 부른다(public/teacher.js:52). tests/purge.test.js:133 통과. 인증 기록 삭제가 실패할 때의 빈틈은 아래 M2 |
| L4 | /join 이 다시 확인하기 전에 좌석 문서를 씀 | 고쳐짐 | lib/rooms.js:332-340. 좌석 문서 쓰기를 다시 확인 뒤로 옮기고, 권한 문서 ver 와 sid 를 읽는 트랜잭션 안에서 읽기 둘(권한 문서, 좌석 문서) 다음에 쓴다. 번호 넘기기의 bumpSeat 와 같은 권한 문서를 두고 다투므로 한쪽이 다시 시도되고, 넘기기가 먼저면 ver 가 달라 false, 입장이 먼저면 넘기기의 좌석 비우기(250행)가 뒤에 덮는다. 퇴장과 겹쳐도 같은 이치로 blockedUntil 이 0 으로 남지 않는다. tests/rooms.test.js:445 통과 |
| L5 | 기다리기 화면이 15초마다 반 토큰 서명 | 고쳐짐(서버 선택은 남음) | public/student.js: 간격 30초, 화면이 숨으면 묻지 않음, 다시 보이면 한 번, 겹쳐 묻지 않음, stopWait 이 visibilitychange 듣기도 뗀다. 학생 30명 기준 분당 서명 많아야 60번. 3차의 서버 안(body `{tokens:false}` 이거나 남은 시간이 길면 서명 건너뛰기)은 하지 않았다. 비용만의 문제라 결함으로 세지 않는다 |

## 운영 저장소에서만 드러나는 조건 다시 확인

- 복합 색인: 위 D1 줄과 같다. 서버와 화면 모두 조건 하나이거나 조건이 없다. 규칙(rules/firestore.class.rules)의 목록 읽기도 경로와 토큰만 보므로 질의 모양에 걸리지 않는다
- 트랜잭션 순서: lib/shared/gcp.js:151-171 은 REST 트랜잭션이라 쓰기를 모아 두었다가 commit 때 보낸다. 그래도 모든 트랜잭션(strokes.js:166, 197, 217, lessons.js:41, 63, 113, 147, 162, rooms.js:64, 218, 332)이 읽기를 모두 끝낸 뒤 쓴다. ABORTED 는 다섯 번까지 다시 한다
- 500개 상한: gcp.js:121 이 넘으면 던지고, 부르는 곳은 모두 500씩 자른다(strokes.js:227, 249, purge.js:49). 판서 저장 트랜잭션은 많아야 21건(선 20 + 각자 부모 1), 반 만들기 좌석은 30건
- 문서 1 MiB: 선 하나는 pts 4,500개가 상한이고 요청 본문이 256kb 라 문서 하나가 수십 KB 를 넘지 않는다. 권한 문서는 좌석 30칸, 수업 문서는 작은 필드뿐이다
- 값 형식: 저장 값에 겹친 배열이 없다(pts 는 [x,y,p,...] 한 줄 배열, public/shapes.js:51-52). undefined 는 encFields(gcp.js:30)가 빼고 null 로 바꾸지 않는다
- Upstash JSON 자동 해석: 출입증, 코드 색인, 막힘은 U.parseJson 이 문자열과 객체를 모두 받는다. 잠금 값(U.rand 12바이트 base64url)과 코드 해시(hex 64자)는 모두 숫자로만 된 값이 나올 확률이 1e-11 이하라 String 비교가 어긋날 일이 사실상 없다. 어긋나도 잠금은 10초와 15초 뒤 저절로 풀린다
- EVAL 인자: incrEx, 판서 reserve, release, drop 모두 `.map(String)` 이나 String() 으로 넘기고 Lua 에서 tonumber 로 읽는다. 돌려받는 값은 Number() 로 감싼다

## 새로 찾은 것

### M1 (낮음, 비용과 화면) 함께 쪽 지우기가 옛 선을 500개만 지우고 나머지는 아무도 이어 지우지 않는다

- 위치: lib/strokes.js:225-228(한 번에 clearBatch 500, 응답 `more`), public/lesson.js:81-87(쪽 지우기 단추가 `more` 를 보지 않음), public/lesson.js:107(구독이 `page ==` 만이라 옛 세대 선도 내려받음)
- 실패 장면: 함께 쪽에 선이 2,000개 가까이 쌓인 뒤 교사가 쪽을 지우면 500개만 지워지고 1,500개가 30일 정리까지 남는다. 화면은 세대(epoch)로 걸러 그리지 않으므로 겉보기는 맞지만, 그 쪽을 보는 학생 30명과 교사가 구독을 열 때마다 남은 옛 선을 모두 내려받는다(쪽을 오갈 때마다 읽기 수천 건). 같은 쪽을 몇 번 더 채우고 지우면 남은 선이 4,000개(pageScan)를 넘어 한 번의 지우기 질의가 옛 선을 다 보지도 못한다. 기능이 멈추지는 않는다. 각자 쪽은 상한이 300이라 이 일이 없다
- 고칠 방법: 서버가 한 요청 안에서 500씩 몇 번(쪽 상한 2,000이면 네 번) 되풀이해 지우거나, 화면이 `more` 가 참인 동안 같은 주소를 다시 부른다. 구독 쪽은 `epoch ==` 같음 조건을 더해 옛 선을 내려받지 않게 할 수 있다(같음 조건끼리는 단일 필드 색인 병합으로 돌지만, 운영 DB 에 한 번 보내 확인한 뒤 쓴다)

### M2 (낮음, 개인정보 약속) 교사 정리에서 인증 기록 삭제가 실패하면 다시 시도할 길이 없다

- 위치: lib/rooms.js:78-79(동의 기록 `class_teachers/{uid}` 를 먼저 지우고 그다음 deleteAuthUser), lib/purge.js:179-184(다음 실행은 class_teachers 질의로만 대상을 찾음)
- 실패 장면: 1년 안 쓴 교사를 정리하다 Identity Toolkit 호출이 일시 장애(503)나 시간 초과로 실패하면, 동의 기록은 이미 지워져 다음 날 질의에 그 교사가 다시 나오지 않는다. Firebase 인증 기록(구글 이메일, 이름, 사진 주소)이 영영 남는다. 그 실패는 run() 을 던지게 해 그날 정리 작업 전체가 500 으로 끝난다(다음 날은 그 교사가 빠져 다시 돈다). 탈퇴 단추에서 같은 일이 나면 교사가 다시 누를 수 있지만 화면은 이미 로그아웃할 수 있다
- 고칠 방법: deleteAuthUser 를 동의 기록 삭제보다 먼저 하거나, 실패하면 class:purge 대기열에 교사 항목(예: `t:<uid 해시>` 대신 다시 지울 수 있게 uid 를 담은 class: 키)을 남겨 다음 실행이 다시 지운다. 정리 작업에서는 교사 한 명의 실패가 run() 전체를 멈추지 않게 try 로 감싸고 건너뛴다

## 문제없음으로 확인한 것

- 교사 인증과 주인과 동의: 반 경로 ownRoom(auth.js:42-55), 수업 경로 ownLesson(lessons.js:89-98), 판서와 띄우기 loadLesson(strokes.js:111-125) 모두 반 owner 와 동의 판 번호를 본다. GET 과 POST /rooms 는 requireConsent. 탈퇴하거나 정리된 반은 owner '' 라 아무도 못 쓴다. 교사 ID 토큰은 sign_in_provider google.com 만 받는다
- 학생 출입증: checkPass(auth.js:57-70)가 막힘, ver, sid 를 매번 보고 heartbeat, 손들기, 판서 셋, 수업 토큰, /refresh 가 모두 지난다. 수업 토큰은 ver 와 sid 를 한 번 더 견준다(lessons.js:195)
- 다른 반과 다른 수업: 학생 쓰기는 lesson.rid 와 출입증 rid 를 견주고 문지기가 liveLid 일치를 본다. 교사의 ?sid, body.sid 는 SID 모양 확인 뒤 자기 수업 안 경로만 만든다
- 닫기와 3시간 자동 닫기: 모든 판서 경로(저장, 선 지우기, 쪽 지우기, 띄우기, 내리기)가 loadLesson 안에서 assertLessonWritable 을 지나고, 저장 트랜잭션이 다시 본다. 반 목록(liveLidOf), 교사와 학생 토큰, /join 과 /refresh 도 그대로다. 탈퇴와 1년 정리는 liveLid 를 비우고 모든 ver 를 올려 학생 읽기를 바로 끊는다
- 코드 원문: 반 만들기, 새로 뽑기, 넘기기 응답으로만 나가고 Redis 에는 HMAC 만. 로그는 경로와 오류 코드만
- 접두사: Firestore 는 class_rooms, class_lessons, class_teachers 만, Redis 는 모두 class: 로 시작. 정리 작업은 assertClass 로 한 번 더 막는다
- 규칙 격리: 이번 커밋에서 규칙은 바뀌지 않았다. 합본의 쭘 부분은 "같음"
- 공유 Firebase 프로젝트의 인증 기록: AIroom 저장소에는 구글 로그인(GoogleAuthProvider, signInWithPopup)이 없어, 탈퇴와 1년 정리의 deleteAuthUser 가 다른 앱 사용자를 지울 일은 없다
- 화면과 서버 맞물림: 바뀐 곳(teacher.js 의 openLesson, student.js 의 기다리기)은 서버 응답 모양을 새로 기대하지 않는다

## 참고(결함 아님)

- 3차 참고 항목(탈퇴 뒤 출입증 키와 cl_ 사용자, 탈퇴 직후 1시간 안의 구글 ID 토큰, X-Test-Student 머리, clientIp 의 process.env)은 그대로다
- public/lesson.js:109 의 주석은 "각자 쪽 세대는 규칙이 읽기를 허락하지 않는다" 고 하지만 규칙(firestore.class.rules:96)은 본인에게 허락한다. 동작에는 상관없다
- 판서 저장 트랜잭션이 수업 문서를 읽어 잠그므로 학생 30명이 동시에 그릴 때 교사의 상태 바꾸기 트랜잭션이 잠깐 기다리거나 다시 시도될 수 있다. 다시 시도 다섯 번 안에 끝날 양이지만 운영 첫 수업에서 지연을 지켜볼 만하다
