# P1 감사 2회차 (feat/phase1, 6464bbd)

## 판정: FAIL (서버 쪽 F1~F12 는 모두 고쳐짐, 화면 쪽 중간 결함 1건)

1회차 결함 F1~F12 는 코드를 읽고 시험으로 다시 확인했을 때 모두 실제로 고쳐졌다. 보안, 개인정보, 접두사, 규칙 격리에서 새 중간 이상 결함은 찾지 못했다. 다만 3시간 자동 닫기로 끝난 수업이 반 목록에 "수업 중"으로 남고, 교사가 "수업으로 가기"를 누르면 아무것도 쓸 수 없는 끝난 수업 화면으로 들어가는 결함(N1)이 있다. 교사가 닫기를 누르지 않고 수업을 마치는 흔한 경우마다 다음 수업 시작에서 겪으므로 중간으로 본다. 고치는 양은 작다.

검사한 것
- `node --test tests/*.test.js`: 76개 모두 통과
- `node rules/merge.js`: 합본 작성 성공, 쭘 부분 보존 확인 "같음"(1480자), 합본 6863자
- `node scripts/sim30.js`: 서버 호출 1410번 모두 성공(429 0, 그 밖 0). 1회차 넘김 사항(권한 문서가 없어 모두 실패)은 풀렸다. 다만 출력 문구 "요청당 2" 는 실제 4230/1410 = 3 과 맞지 않는다(문구만 고치면 됨)
- `rules/check.js` 는 운영 DB 를 건드릴 수 있어 돌리지 않았다
- 임시 폴더(저장소 밖) 시험: 실제 mountApi 조립에 가짜 저장소를 붙여 4시간 뒤 반 목록, 교사 수업 토큰, 탈퇴, 요청자 IP 를 확인했다(아래 N1, N4)

## 1회차 결함 다시 확인

| 번호 | 내용 | 판정 | 확인한 곳과 방법 |
|---|---|---|---|
| F1 | 접속 표시와 손들기 404 | 고쳐짐 | lib/people.js:197-202, 233, 246 이 `guard(fb, lid, s.rid, now())` 로 부른다. server.test 와 sim30 이 실제 assertLessonWritable 로 200 을 받는다 |
| F2 | 새로 뽑기 겹침 | 고쳐짐 | lib/rooms.js:67-73 좌석 잠금(SET NX EX 10, 내 값일 때만 풂), 75-88 mintCode 다시 읽기 확인. reissue, reassign, kick 모두 잠금 안 |
| F3 | ver 먼저, 코드 나중 | 고쳐짐 | lib/rooms.js:204-206, 214-217 에서 dropCode 가 bumpSeat 앞. /join 은 출입증을 쓴 뒤 코드 키와 ver, sid 를 다시 본다(295-298) |
| F4 | 퇴장 순간 토큰 | 고쳐짐 | lib/rooms.js:292-294 출입증을 쓴 뒤 막힘을 다시 보고 있으면 출입증을 지운다. 토큰은 그 뒤(299). 순서를 따져 보면 남는 틈에서 나간 토큰은 모두 옛 ver 라 규칙에서 막힌다 |
| F5 | 탈퇴 범위 | 고쳐짐 | lib/rooms.js:121-145. 코드 색인 즉시 삭제, 모든 좌석 ver 올림과 liveLid 비움, 반과 수업을 정리 대기열에 넣음, 동의 기록 삭제, Identity Toolkit accounts:delete(lib/shared/gcp.js:199-203). 정리 작업이 수업을 반보다 먼저 지워 sid 모으기도 맞다. 남는 것은 cl_ 맞춤 토큰 사용자(개인정보 없음) |
| F6 | 동의 판 번호 | 고쳐짐 | lib/auth.js:147-149 ownRoom, lib/lessons.js:55-59, 91, 100, lib/strokes.js:119. 반 토큰, 좌석 바꾸기, 수업 열기와 상태와 닫기와 토큰, 교사 판서와 띄우기 모두 막힌다 |
| F7 | 각자 쪽 세대 문서 | 고쳐짐 | lib/purge.js:102 |
| F8 | 규칙 pages 경로 | 고쳐짐 | rules/firestore.class.rules:96 |
| F9 | 틀린 코드 제한 | 고쳐짐(조건 있음) | lib/rooms.js:260-270 먼저 세고 맞으면 되돌림, 기기 머리 없으면 IP 로 셈. IP 는 N4 참고 |
| F10 | /refresh 제한 | 고쳐짐(일부 남음) | lib/rooms.js:309 좌석당 분당 10회, 35, 63-65 반 토큰 uid 고정. 수업 토큰 두 곳은 아직 무작위 uid(N5) |
| F11 | 오류 처리 | 고쳐짐 | lib/lessons.js:160, lib/rooms.js:243-253 차례로 기다림, server.js:45-60 공통 처리기, lib/auth.js:113-121 원문 숨김, lib/strokes.js:254-257 ClassError 만 답함 |
| F12 | 모르는 kid | 고쳐짐 | lib/google-id.js:215-246 60초에 한 번만 다시 받음 |

## 새로 찾은 것

### N1 (중간, 기능) 자동 닫기로 끝난 수업이 반 목록에 "수업 중"으로 남고, 교사가 끝난 수업 화면에 갇힘

- 위치: lib/rooms.js:98(myRooms 의 liveLid), lib/lessons.js:169-177(review 응답), public/teacher.js:92-94, 185-191, public/lesson.js:279
- 원인: 3시간 자동 닫기는 누군가 그 수업에 쓰기를 해야 처리된다. 학생이 모두 나간 뒤에는 아무도 쓰지 않아 권한 문서 liveLid 가 그대로 남는다. GET /rooms 와 /teacher/session 은 그 liveLid 를 마감 여부를 보지 않고 내보낸다. 교사 화면은 "수업 중, 수업으로 가기" 를 띄우고 openLesson 을 건너뛴 채 teacherEnterRoom 을 부른다. 서버는 교사 토큰을 주며 그 자리에서 수업을 닫고 `status: 'ended', review: true` 를 돌려주지만, api.js teacherEnterRoom 과 teacher.js 는 이 값을 보지 않는다. lesson.js 는 끝난 수업이어도 교사 화면은 그대로 둔다(279행은 학생만 내보냄).
- 재현(임시 시험): 수업을 열고 4시간 뒤 GET /rooms 의 liveLid 가 그 수업 id 로 나온다. teacher-token 은 200, status ended, review true 를 준다. 그 뒤에야 liveLid 가 빈다.
- 실패 장면: 교사가 어제 닫지 않고 끝낸 반에서 오늘 "수업으로 가기" 를 누른다. 어제 판서가 보이는 화면에서 선을 그을 때마다 "수업이 끝났습니다" 알림만 뜬다. 학생은 진행 수업이 없어 기다리기 화면에 머문다. 교사가 "수업 닫기" 를 눌러 목록으로 돌아가 "수업 열기" 를 다시 눌러야 수업이 시작된다. 학생 25명 앞에서 수업 시작이 막힌다.
- 고칠 방법(둘 중 하나, 둘 다면 더 좋음):
  1. 서버: myRooms 의 withLive 에서 liveLid 수업의 closeAt 이 지났으면 closeIfExpired 를 부르고 '' 로 내보낸다(반마다 읽기 1건 더).
  2. 화면: teacherEnterRoom 이 teacher-token 응답의 review 를 돌려주고, startLesson 이 review 이면 바로 openLesson 으로 새 수업을 연다. 끝난 수업을 돌아보는 화면이 따로 필요하면 그때 읽기 전용으로 연다.

### N2 (낮음, 화면 계약) 화면이 수업 쪽을 아직 0부터로 본다

- 위치: public/lesson.js:22-23, 153, 201
- 원인: 서버는 이제 수업 문서 page 를 1부터 둔다(lib/lessons.js:10, 105). 화면은 "수업 쪽은 0부터, 판서 쪽 = 수업 쪽 + 1" 로 계산해 첫 수업에서 모두가 판서 2쪽에 쓴다.
- 지금 영향: 쪽 넘기기 단추가 아직 없어 교사, 학생, 띄우기, 좌석표가 모두 같은 계산을 하므로 서로 어긋나지는 않는다. 쪽 넘기기를 붙이면 200쪽에서 판서 201쪽이 되어 400 bad_page 가 나고, 1쪽으로 돌아가는 값 0 은 상태 바꾸기에서 400 이 난다.
- 고칠 방법: drawPage 를 `Number(l?.page) || 1` 로 바꾸고 주석을 고친다.

### N3 (낮음, 화면 계약) 403 consent_required 를 동의 화면으로 돌리지 않음

- 위치: public/teacher.js:69, 165-178, 185-191, public/lesson.js 의 lessonState 호출들, public/ui.js:38
- 원인: 서버는 동의 판 번호가 다르면 교사 쓰기 모든 곳에서 403 consent_required 를 준다. 화면은 이 코드를 따로 다루지 않고 알림 문구만 띄운다. teacher.js 41행은 401 만 로그인으로 돌린다.
- 실패 장면: CONSENT_VER 를 올려 배포한 뒤 열린 화면을 쓰던 교사는 단추마다 "다시 동의해 주세요" 알림만 보고 동의 화면으로 가는 길이 없다. 새로 고치면 afterLogin 이 동의 화면으로 보내므로 복구는 된다.
- 고칠 방법: api.js request 나 tcall 에서 403 consent_required 를 받으면 한 곳에서 `startTeacher()` 의 동의 단계로 보내는 처리기를 부른다.

### N4 (낮음, 남용) req.ip 도 결국 X-Forwarded-For 첫 값을 믿는다

- 위치: server.js:5, lib/rooms.js:43-44
- 원인: `trust proxy` 를 true 로 두면 Express 의 req.ip 는 X-Forwarded-For 의 가장 왼쪽 값이다. 임시 시험에서 머리 `6.6.6.6, 1.2.3.4` 를 보내자 req.ip 가 6.6.6.6 이었다. 주석의 "요청자가 쓴 X-Forwarded-For 첫 값을 믿지 않는다" 는 사실과 다르다.
- 영향: Vercel 은 이 머리를 덮어쓰므로 운영에서는 괜찮다. 다른 곳(로컬 서버를 학교망에 띄우는 시연 등)에 올리면 틀린 코드 IP 제한(분당 30)을 머리만 바꿔 피할 수 있다.
- 고칠 방법: Vercel 에서는 `x-real-ip` 또는 `x-vercel-forwarded-for` 를 쓰거나, `trust proxy` 를 1(바로 앞 프록시 하나)로 둔다. 적어도 주석을 바로잡는다.

### N5 (낮음, 비용) 수업 토큰 두 곳은 아직 무작위 uid

- 위치: lib/lessons.js:176, 188, lib/shared/tokens.js:41-44
- 원인: F10 고침은 반 토큰과 /join, /refresh 만 uid 를 고정했다. 교사 수업 토큰(50분마다 갱신, 수업에 들어갈 때마다)과 학생 /lessons/:lid/token 은 issueToken 이 `cl_` + 무작위로 만든다.
- 영향: 교사 수업 한 번에 Firebase 인증 사용자가 2~4개씩 쌓인다. 개인정보는 없고 분당 10회 제한이 있어 급하지 않다.
- 고칠 방법: rooms.js 의 tokenUid 를 shared 로 옮겨 lessons 도 `'teacher:'+uid+':'+rid` 와 sid 로 고정한다.

### N6 (낮음, 비용) 제한보다 비싼 확인이 먼저 돈다

- 위치: lib/rooms.js:308-309, lib/lessons.js:180-182
- 원인: /refresh 와 학생 수업 토큰은 출입증 확인(Redis 2건, Firestore 1건)을 한 뒤에 횟수를 센다. 제한에 걸린 요청도 Firestore 읽기를 낸다. 또 기다리기 화면(public/student.js:99-102)이 15초마다 /refresh 를 불러 그때마다 반 토큰 서명을 새로 하고 버린다(학생 30명이면 분당 서명 120번).
- 고칠 방법: 출입증 해시로 먼저 세고 확인한다. 기다리기 화면은 반 토큰이 필요 없으니 liveLid 만 묻는 가벼운 길을 두거나, 서버가 lesson 이 없을 때 반 토큰을 생략하는 선택을 둔다.

### N7 (낮음, 무결성) 반 만들기의 학생 30명 상한이 동시 요청에 약함

- 위치: lib/rooms.js:166-173
- 원인: 지금 쓰는 칸 수를 읽고 반을 만든다. 같은 교사가 두 화면에서 동시에 20명 반을 만들면 둘 다 통과해 40명이 된다. 교사 본인만 할 수 있어 위험은 작다.
- 고칠 방법: `class:lock:teacher:<uid>` 같은 잠금 안에서 하거나 교사 문서에 칸 수를 트랜잭션으로 더한다.

## 문제없음으로 확인한 것

- 교사 경로의 주인 확인: 반 경로는 ownRoom, 수업 경로는 ownLesson, 판서와 띄우기는 loadLesson 이 반 owner 와 견준다. 탈퇴한 반은 owner 가 '' 라 어느 교사도 못 쓴다.
- 학생 출입증: checkPass 가 매번 막힘, 권한 문서 ver, sid 를 본다. heartbeat 의 본문 pass 는 머리가 없을 때만 옮긴다.
- 다른 반, 다른 수업 쓰기: 모든 학생 쓰기가 lesson.rid 와 출입증 rid 를 견준다(lib/lessons.js:24, lib/strokes.js:115). 학생 각자 쪽은 자기 sid 로만 정해진다. 교사의 ?sid 와 body.sid 는 자기 수업 안 경로만 만든다.
- 닫기와 3시간 자동 닫기: heartbeat, 손들기, 판서 쓰기와 지우기와 쪽 지우기, 띄우기, 상태 바꾸기, 학생 수업 토큰 모두 문지기나 트랜잭션에서 status, closeAt, liveLid 를 본다. 판서 쓰기는 트랜잭션 안에서 한 번 더 본다.
- 학생 코드 원문: 응답으로만 나가고 Redis 에는 HMAC 만 둔다. 로그(server.js:54, lib/auth.js:115)에는 경로와 오류 코드만 남는다. QR 주소는 # 뒤라 서버 기록에 남지 않는다.
- 접두사: Firestore 경로는 모두 class_rooms, class_lessons, class_teachers. Redis 키는 lib/shared/redis.js K 와 class:lock, class:purge:stage, class:roomkeys, class:quiz 로 모두 class: 로 시작한다. 정리 작업은 assertClass 로 한 번 더 막는다.
- 규칙 격리: 반 토큰(lid 없음)으로는 class_lessons 를 못 읽는다. 학생은 access, people 을 못 읽고 남의 hands, mine, mine/pages, dm, subs 를 못 읽는다. 교사 기록은 구글 로그인 본인만 읽는다. 쭘 부분은 합본에서 그대로다.
- 구글 인증 기록 삭제가 쭘에 닿는지: AIroom 화면과 lib 에 구글 로그인(GoogleAuthProvider, signInWithPopup)이 없어, 지워지는 구글 사용자는 쭘 수업 교사뿐이다.
- 화면과 서버 맞물림: api.js 의 경로, 머리(Authorization, X-Class-Pass), 몸 모양(consent 의 ver, agree, name, 반 만들기, 좌석 네 가지, 수업 열기의 mode, 상태 바꾸기, 띄우기의 sid 와 page, 판서의 strokes 와 mine, 쪽 지우기, heartbeat 와 sendBeacon 본문 pass, 손들기 up)이 서버와 맞는다. 쪽 번호 계산만 N2 처럼 어긋나 있다.

## 참고

- 교사 수업 토큰 until 은 닫힌 수업에도 1시간이다. 규칙 clLTeacher 는 liveLid 를 보지 않으므로 탈퇴한 교사가 들고 있던 토큰도 그 시간 동안 읽기가 된다. 의도(돌아보기)와 맞으니 동의 화면 설명과만 맞추면 된다.
- 모르는 kid 다시 받기를 60초에 한 번으로 묶어, 구글이 열쇠를 막 바꾼 순간 그 틈을 다른 요청이 먼저 쓰면 진짜 교사가 최대 60초 동안 401 을 볼 수 있다. 화면이 401 에서 다시 로그인으로 보내므로 큰 문제는 아니다.
- 반 운영 경로는 ownRoom 과 assertConsent 가 같은 교사 문서를 두 번 읽는다(수업 열기). 비용만 조금 늘어난다.
