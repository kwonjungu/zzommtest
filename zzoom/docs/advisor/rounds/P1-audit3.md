# P1 감사 3회차 (feat/phase1, 32e9cb7)

## 판정: FAIL (중간 결함 1건: 운영 Firestore 에서 쪽 지우기와 띄우기가 복합 색인 없이 실패)

2차 결함 N1~N7 은 코드를 읽고 시험으로 다시 확인했을 때 모두 고쳐졌다(N3, N6 은 남은 몫이 조금 있음, 아래 표). 교사 인증, 주인 확인, 동의 확인, 학생 출입증, 다른 반과 다른 수업 쓰기, 3시간 자동 닫기, 접두사, 규칙 격리에서는 새 중간 이상 결함을 찾지 못했다. 다만 판서 모듈의 Firestore 질의 두 개가 복합 색인을 요구하는데 저장소 어디에도 색인 정의나 만들기 절차가 없다(D1). 가짜 Firestore 는 색인을 따지지 않아 시험과 sim30 이 모두 통과하지만, 운영에서는 교사가 "쪽 지우기"나 "띄우기"를 누를 때마다 500 이 난다. 판서 기능의 핵심 둘이라 중간으로 본다. 고치는 양은 작다.

검사한 것
- `node --test tests/*.test.js`: 81개 모두 통과
- `node rules/merge.js`: 합본 작성 성공, 쭘 부분 보존 "같음"(1480자), 합본 6863자
- `node scripts/sim30.js`: 서버 호출 1410번 모두 성공(429 0, 그 밖 0). 2차 때 지적한 "요청당 2" 문구는 그대로다(실제 4230/1410 = 3, 문구만의 문제)
- `rules/check.js` 는 지시대로 돌리지 않았다
- 임시 시험(저장소 밖 scratchpad/audit3/ledger.js): 가짜 저장소로 30일 지난 수업 정리 뒤 판서 장부 키가 남는지 확인(아래 L2)

## 2차 결함 다시 확인

| 번호 | 내용 | 판정 | 확인한 곳과 방법 |
|---|---|---|---|
| N1 | 자동 닫기로 끝난 수업이 반 목록에 "수업 중" | 고쳐짐 | 서버: lib/rooms.js:101-109 liveLidOf 가 수업 문서를 읽어 끝났거나 없으면 '', closeAt 이 지났으면 closeIfExpired(lib/lessons.js:62-69)로 닫고 '' 를 낸다. 116행에서 GET /rooms 와 /teacher/session 모두 이 값을 쓴다. 화면: public/api.js:179-185 가 status 와 review 를 돌려주고 public/teacher.js:199-206 이 끝난 수업이면 새 수업을 연다. rooms.test "감사 2차 N1" 통과 |
| N2 | 화면 쪽 번호 0부터 | 고쳐짐 | public/lesson.js:23 drawPage 가 `Number(l?.page) \|\| 1`, 153행 좌석표 teacherPage, 201행 heartbeat getPage 모두 같은 함수. 판서 board, 띄우기(179행)도 같은 값 |
| N3 | 403 consent_required 를 동의 화면으로 | 고쳐짐(한 경로 남음) | public/api.js:105-114 tcall 이 공통 처리기를 부르고 public/teacher.js:13-18 이 동의 화면을 띄운다. 다만 "수업 열기" 경로에서는 바로 뒤 catch 가 반 목록으로 덮어쓴다(L1) |
| N4 | req.ip 가 X-Forwarded-For 를 믿음 | 고쳐짐 | server.js:5 trust proxy 없음. lib/rooms.js:46-52 clientIp 가 Vercel 에서는 x-real-ip, x-vercel-forwarded-for 만, 밖에서는 소켓 주소. rooms.test "감사 2차 N4" 통과 |
| N5 | 수업 토큰 무작위 uid | 고쳐짐 | lib/lessons.js:77-80 issueFixed 가 rooms.tokenUid(lib/rooms.js:36)를 쓴다. 교사 181행 'teacher:'+uid+':'+rid, 학생 197행 sid. 번호나 별명은 uid 씨앗에 없다 |
| N6 | 비싼 확인이 횟수 제한보다 먼저 | 고쳐짐(참고 하나 남음) | lib/rooms.js:334 /refresh, lib/lessons.js:186-190 학생 수업 토큰 모두 출입증 해시로 먼저 센다. 2차에서 함께 적은 "기다리기 화면이 15초마다 /refresh 로 반 토큰 서명" 은 그대로다(L5) |
| N7 | 학생 30명 상한 경합 | 고쳐짐 | lib/rooms.js:185-196 교사 단위 잠금(class:lock:teacher:<uid 해시>, 15초, 내 값일 때만 풂) 안에서 세고 반 문서와 권한 문서를 쓴다. rooms.test "감사 2차 N7" 통과 |

## 새로 찾은 것

### D1 (중간, 운영 기능) 쪽 지우기와 띄우기 질의가 복합 색인을 요구하는데 색인이 없다

- 위치: lib/strokes.js:223(쪽 지우기 `where page == p` 와 `where epoch < e`), lib/strokes.js:236(띄우기 `where page == p`, `where epoch == e`, `orderBy at`), lib/shared/gcp.js:124-135(질의를 그대로 runQuery 로 보냄). 저장소에 firestore.indexes.json 이나 색인 만들기 절차가 없고, AIroom 쪽 쭘 설정(firebase.zzoom-test.json)에도 없다.
- 원인: Firestore 는 한 필드의 같음 조건과 다른 필드의 범위 조건을 섞거나, 같음 조건과 다른 필드 정렬을 섞으면 복합 색인을 요구하고, 없으면 FAILED_PRECONDITION(400)으로 질의를 거절한다. 자료가 없는 모음이어도 마찬가지다. 가짜 Firestore(tests/fakes/fake-fb.js)는 색인을 보지 않아 strokes.test, server.test, sim30 이 모두 통과한다.
- 실패 장면 1(쪽 지우기): 교사가 "쪽 지우기" 를 누르면 세대 문서는 올라가고 Redis 장부도 비워진 뒤(216-222행) 옛 선 질의에서 오류가 나, server.js:56-59 공통 처리기가 500 server_error 를 준다. 교사 화면은 함께 쪽 세대를 구독하고 있어 그림은 지워진 것처럼 보이지만 매번 "서버에서 문제가 생겼어요" 알림이 뜬다. 옛 선 문서는 하나도 지워지지 않아 30일 정리 때까지 남고, 그 쪽을 구독하는 학생 30명이 지운 선까지 계속 내려받는다(쪽 2,000선 상한이면 구독 한 번에 읽기 수천 건). 학생 각자 쪽 지우기도 500 이 나고 화면 세대가 그대로라 다음 선을 그어 stale_epoch 를 받을 때까지 옛 선이 보인다.
- 실패 장면 2(띄우기): 교사가 각자 그리기 시간에 학생 칸을 눌러 띄우기를 하면 질의에서 바로 500. 사본이 만들어지지 않고 shownSid 도 바뀌지 않아(public/lesson.js:179 에서 showStudent 가 먼저 실패) 띄우기 기능이 운영에서 전혀 동작하지 않는다.
- 고칠 방법(하나만 해도 됨):
  1. 색인 정의 파일을 두고 게시 절차에 넣는다. 모음 id `strokes`, 범위 COLLECTION 으로 (page 오름, epoch 오름) 과 (page 오름, epoch 오름, at 오름) 두 개. 공유 DB zzoom 이라 쭘 쪽 `strokes` 모음에도 색인이 함께 생기지만 읽기 권한과는 상관없다. 게시 뒤 rules/check.js 처럼 실제 DB 에 두 질의를 한 번 보내 확인하는 시험을 더한다.
  2. 색인 없이 쓰게 바꾼다. 쪽 지우기는 `where page == p` 만으로 읽어 서버에서 epoch < e 만 고른다(쪽 상한 2,000선). 띄우기는 `page ==` 와 `epoch ==` 두 같음 조건만 쓰고(단일 필드 색인 병합으로 됨) orderBy 를 빼서 받은 뒤 서버에서 at 으로 정렬한다.
  - 어느 쪽이든 fake-fb 에 "같음과 범위를 섞은 질의, 같음과 다른 필드 정렬을 섞은 질의는 색인 목록에 없으면 거절" 하는 흉내를 더해 같은 일이 다시 숨지 않게 하면 좋다.

### L1 (낮음, 화면) 동의 다시 받기 처리기가 "수업 열기" 에서는 반 목록으로 덮인다

- 위치: public/teacher.js:192-209 startLesson 의 catch(208행 `toast(errText(e)); roomsView();`), public/api.js:111
- 원인: tcall 이 consent_required 를 받으면 처리기가 consentStep() 으로 동의 화면을 그린 뒤 오류를 다시 던진다. startLesson 의 catch 가 그 오류를 받아 roomsView() 를 그려 동의 화면을 바로 덮는다.
- 실패 장면: 동의 판 번호를 올려 배포한 뒤 열려 있던 교사 화면에서 "수업 열기" 를 누르면 알림만 두 번 뜨고 반 목록에 머문다. 새로 고치면 afterLogin 이 동의로 보내므로 복구는 된다. 수업 화면 안(lesson.js 의 toggle, 닫기)에서 이 오류가 나면 동의 화면은 뜨지만 수업 구독과 좌석표 15초 타이머(lesson.js:165)는 정리되지 않고 남는다.
- 고칠 방법: startLesson catch 에서 `e.code === 'consent_required'` 이면 roomsView() 를 부르지 않는다. 처리기에서 지금 열린 수업의 cleanup 을 부르도록 mountLesson 이 돌려주는 cleanup 을 보관해 둔다.
- 참고: 화면의 CONSENT_VER(public/consent.js:5)는 모듈이라 새로 고쳐야 바뀐다. 그래서 배포 직후 열린 화면은 동의 화면을 지나도 서버가 409 consent_outdated("새로 고친 뒤 다시 동의") 를 준다. 이 안내 자체는 맞다.

### L2 (낮음, 정리) 정리 작업이 판서 장부 Redis 키를 엉뚱한 이름으로 지운다

- 위치: lib/purge.js:109 는 `K.strokes(lid, 'shared')`, `K.strokes(lid, sid)` 를 지운다. 실제 장부는 lib/strokes.js:92 `K.strokes(lid, 'count')`, `K.strokes(lid, 'person')` 이다. tests/purge.test.js:50, 58-59 가 틀린 이름을 그대로 시험해 통과한다.
- 재현(임시 시험): 30일 지난 수업에 count, person 해시를 넣고 run() 을 돌리면 수업 문서는 지워지지만 두 해시가 그대로 남는다.
- 영향: 장부는 쓸 때마다 35일 만료(strokes.js:21)라 결국 사라진다. 탈퇴한 교사의 수업 장부(필드에 학생 sid 와 'n번호')가 탈퇴 뒤 최대 35일 남는다. 개인정보는 아니지만 "탈퇴하면 지운다" 와 어긋난다.
- 고칠 방법: purge 의 키 목록을 `K.strokes(lid, 'count')`, `K.strokes(lid, 'person')` 으로 바꾸고 시험도 고친다.

### L3 (낮음, 개인정보 약속) 동의서의 "1년 동안 쓰지 않으면 지운다" 를 하는 코드가 없다

- 위치: public/consent.js:10(보유 기간 고지), 설계서 5-1, 6장 class_teachers 행. lib/purge.js 는 class_teachers 와 Firebase 인증 기록을 보지 않는다. lastLoginAt 은 rooms.js:124, 134 에서 적기만 한다.
- 영향: 첫 동의가 2026년 12월이라 실제 어긋남은 2027년 12월부터다. 그때까지 정리 작업에 넣으면 된다.
- 고칠 방법: 정리 작업에 `class_teachers where lastLoginAt < now - 365일` 질의(단일 필드라 색인 필요 없음)를 더하고, 찾은 교사마다 탈퇴와 같은 처리(반 정리 대기열, 동의 기록 삭제, deleteAuthUser)를 한다. 탈퇴 처리를 rooms.js 밖 함수로 빼 두 곳이 같이 쓰게 한다.

### L4 (낮음, 경합) /join 이 다시 확인하기 전에 좌석 문서를 쓴다

- 위치: lib/rooms.js:304-310(좌석 문서에 별명과 blockedUntil 0 을 씀), 316-322(그 뒤에야 막힘, 코드, ver 를 다시 봄)
- 실패 장면: 학생 A 가 옛 코드로 들어오는 순간 교사가 "다른 학생에게 넘기기" 를 누르면, 넘기기가 비운 별명(242행) 위에 A 의 /join 이 A 의 별명을 다시 쓴다. A 는 409 code_changed 로 나가지만, 새 코드를 받은 학생 B 는 별명 질문 없이 A 의 별명으로 들어온다(설계서 5-2 "새 학생은 앞 학생 기록을 볼 수 없다" 와 어긋남). 퇴장과 겹치면 좌석 문서 blockedUntil 이 0 으로 덮여 교사 화면 표시만 틀린다(실제 막힘은 Redis 라 그대로). 틈이 수십 ms 라 드물다.
- 고칠 방법: 좌석 문서 쓰기를 다시 확인(322행) 뒤로 옮기거나, 권한 문서 ver 를 함께 읽는 트랜잭션 안에서 쓴다.

### L5 (낮음, 비용, 2차 N6 의 남은 몫) 기다리기 화면이 15초마다 반 토큰을 새로 서명한다

- 위치: public/student.js:99-102, lib/rooms.js:336
- 영향: 학생 30명이면 분당 서명 120번과 출입증 확인 읽기 120번. 제한(분당 10)에는 걸리지 않는다.
- 고칠 방법: 기다리기 화면용으로 토큰 없이 liveLid 만 돌려주는 선택(예: body `{ tokens: false }`)을 두거나, 반 토큰이 아직 20분 넘게 남았으면 서명을 건너뛴다.

## 문제없음으로 확인한 것

- 교사 인증: lib/google-id.js:58 이 sign_in_provider google.com 만 받아 맞춤 토큰으로 받은 ID 토큰(cl_ 사용자)으로는 교사 API 를 못 부른다. aud, iss, exp, iat, auth_time, kid, 서명 모두 본다.
- 주인과 동의: 반 경로는 auth.ownRoom(lib/auth.js:140-153, 주인과 동의 판 번호), 수업 경로는 ownLesson(lib/lessons.js:89-98), 판서와 띄우기는 loadLesson(lib/strokes.js:110-124)이 반 owner 와 동의를 본다. GET /rooms, POST /rooms 는 requireConsent. 탈퇴한 반은 owner '' 라 어느 교사도 못 쓴다.
- 학생 출입증: checkPass(lib/auth.js:155-168)가 막힘, 권한 문서 ver, sid 를 매번 본다. heartbeat, 손들기, 판서, 쪽 지우기, 수업 토큰, /refresh 모두 이 길을 지난다. 수업 토큰은 한 번 더 ver 와 sid 를 견준다(lessons.js:193-195).
- 다른 반과 다른 수업: 학생 쓰기는 모두 lesson.rid 와 출입증 rid 를 견주고(lessons.js:24, strokes.js:115) 문지기가 liveLid 일치를 본다(lessons.js:49). 교사의 ?sid 와 body.sid 는 SID 모양 확인 뒤 자기 수업 안 경로만 만든다.
- 닫기와 3시간 자동 닫기: 문지기(heartbeat, 손들기, 판서 쓰기와 지우기, 쪽 지우기, 띄우기와 내리기, 학생 수업 토큰), 상태 바꾸기 트랜잭션, 판서 쓰기 트랜잭션 재확인, 교사 토큰(돌아보기 표시), /join 과 /refresh 의 tokensFor(closeAt 지나면 수업 토큰 안 줌), 반 목록(liveLidOf) 모두 처리한다. 수업 토큰 until 은 closeAt 을 넘지 않는다(lib/shared/tokens.js:7).
- 학생 코드 원문: 응답으로 한 번만 나가고 Redis 에는 HMAC 만(rooms.js:86-87). 로그(server.js:54, auth.js:115)는 경로와 오류 코드만. QR 주소의 코드는 # 뒤이고 public/app.js:36 이 읽자마자 주소창에서 지운다.
- 접두사: Firestore 경로는 class_rooms, class_lessons, class_teachers 만. Redis 키는 K(lib/shared/redis.js:16-26)와 class:lock:, class:purge:stage:, class:roomkeys:, class:quiz:live: 로 모두 class: 시작. 정리 작업은 assertClass 로 한 번 더 막는다.
- 규칙 격리(rules/firestore.class.rules): 반 토큰은 lid 클레임이 없어 class_lessons 를 못 읽는다. 학생은 access, people 을 못 읽고 남의 hands, mine, mine/{sid}/strokes, mine/{sid}/pages, dm, subs 를 못 읽는다(96행 pages 는 교사와 본인만). 모든 학생 읽기는 권한 문서 ver, sid, 수업은 liveLid 까지 견준다. 교사 기록은 구글 로그인 본인만. 반과 수업 목록 읽기는 막혀 있다. 합본의 쭘 부분은 그대로다.
- 화면과 서버 맞물림: api.js 의 경로, 머리(Authorization, X-Class-Pass), 몸(동의 ver, agree, name, 반 만들기, 좌석 네 가지, 수업 열기 mode, 상태 바꾸기, 띄우기 sid 와 page, 판서 strokes 와 mine, 쪽 지우기, heartbeat 와 sendBeacon 본문 pass, 손들기 up), 응답(teacher-token 의 status 와 review, /join 과 /refresh 의 token, lesson 모양, 409 lesson_live 의 lid)이 서버와 맞는다. 쪽 번호도 이제 양쪽 모두 1부터다.
- 죽는 길: 각 라우터의 wrap 이 오류를 sendErr 나 next 로 넘기고 공통 처리기가 원문 없이 답한다. 잘못된 JSON 은 400. 잠금은 finally 에서 내 값일 때만 풀고, 못 풀어도 만료로 풀린다.

## 참고(결함 아님)

- 탈퇴 뒤에도 학생 출입증 키(class:pt:<해시>, 값 rid, no, sid)와 cl_ 맞춤 토큰 사용자가 남는다. 출입증은 ver 가 올라 쓸 수 없고 학년도 끝에 만료된다. 개인정보는 없다.
- 탈퇴 직후 1시간 안에는 지운 Firebase 사용자의 구글 ID 토큰이 아직 검증을 통과한다(토큰 취소 확인 없음, google-id.js:6 에 적힌 한계). 그 토큰으로 동의를 다시 하면 지운 사용자 uid 로 class_teachers 문서가 생길 수 있다. 화면이 탈퇴 뒤 바로 로그아웃하므로 일부러 하지 않으면 생기지 않는다.
- lib/strokes.js:99 가 운영 코드에서도 X-Test-Student 머리를 학생 요청 표시로 본다. 출입증이 없으면 401 이라 해는 없지만 시험 전용 머리는 빼는 편이 깔끔하다.
- clientIp(lib/rooms.js:46)는 createRouter 의 env 가 아니라 process.env 를 본다. 시험에서 env 를 바꿔 넣어도 IP 규칙은 바뀌지 않는다.
