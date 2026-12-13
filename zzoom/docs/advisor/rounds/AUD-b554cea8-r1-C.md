판정: FAIL
후보: b554cea8a6e72ca8

# C 저장소와 데이터 무결성 감사 (사전 감사 1회차)

- 기준 커밋 988458e + 커밋 안 된 변경 69개 파일. `node .claude/skills/class-audit/scripts/candidate.js` 로 후보 id 가 b554cea8a6e72ca8 임을 확인했다.
- 대상: lib/quiz.js, lib/polls.js, lib/tasks.js, lib/quiz-gen.js, lib/purge.js 변경분, server.js mountApi, lib/shared/(gcp.js, fb.js, redis.js, util.js).
- 감사 초점: A01 C-A01-3, T02 D-T02-4.
- 재현 스크립트는 모두 격리 임시 폴더 `C:/Users/권준구/AppData/Local/Temp/claude/s/979546733521/scratchpad/audit-b554cea8-r1/C/` 에 두었다(harness.js, r1~r4). 저장소의 실제 모듈과 tests/fakes 를 그대로 불러 돌렸다. 저장소 파일은 고치지 않았다.
- 기존 시험: `node --test tests/*.test.js` 202개 통과.
- 구현 보고서(T2-Q.md, T1-I.md)는 독자 검토를 마친 뒤 대조했다. 보고서 설명과 코드는 일치하지만, 아래 결함은 보고서가 다루지 않은 경로다.

## 확인한 것(문제없음)

1. 색인: lib/ 의 fb.query 는 모두 조건 하나(같음 또는 단일 범위)이고 정렬이 없다. tasks.js:156 은 `page ==` 하나만 묻고 세대 거르기와 정렬을 코드에서 한다. tests/indexes.test.js 가 새 모듈까지 훑는다(새 질의는 tasks.js 하나).
2. 트랜잭션: tasks 만들기와 제출, 피드백, 다시 내기, quiz 의 넘기기 차지, 결과 쓰기, 실시간 공개 쓰기는 모두 읽기를 먼저 끝낸 뒤 쓰고, 한 트랜잭션 쓰기는 2건 이하다. gcp.js 는 쓰기를 모았다가 commit 하므로 순서 위반이 생기지 않는다. ABORTED 는 4번까지 다시 한다.
3. 묶음: purge 의 removeCollection 은 목록 500건 단위로 batch 를 만들고 gcp.batch 가 500 초과를 거절한다. 새 모듈에 batch 쓰기는 없다.
4. 값 형식: 그림 사본 pts 는 평평한 숫자 배열(배열 속 배열 없음), slim 이 undefined 를 뺀다. quiz 결과 문서의 live, answers 는 숫자 문자열 키 맵이고 update 의 updateMask 는 맨 위 필드 이름(score, advancing, voided 등)만 써서 따옴표가 필요한 경로가 없다.
5. Upstash 반환 형식: quiz 정답 키는 `U.parseJson` 으로 객체와 문자열을 모두 받는다. 원표 해시의 '#start' '#end' 는 Number 로, '#agg' 는 String 으로 견준다. 's:<sid>' 값은 요청식별자로 시작하는 '|' 묶음이라 JSON 으로 읽히지 않는다. hgetall 빈 해시 null 은 `|| {}` 로 받는다.
6. Lua: EVAL 인자는 모두 문자열이다(quiz.js:221, 367, 421, polls.js:136). quiz 답 Lua 는 재전송 판정, 원표 유실(-3), 마감(-1), 첫 답만(-2)을 한 스크립트 안에서 원자로 한다. 투표 Lua 는 '#status' 와 'v:<sid>' 를 원자로 본다. 투표는 마감(closeVotes)이 Lua 와 같은 표시('#status')를 바꾸므로 마감 뒤 접수가 없다.
7. 각자 풀기 마감 중 오류: 일찍 마감에서 원표 마감 당기기가 하나라도 실패하면 503 으로 멈추고 status 를 바꾸지 않아 공개되지 않는다(quiz.js:364~371). 자연 마감은 '#end' 가 closeAt 이라 Lua 가 막는다.
8. 같은 학생 다른 문항 동시 제출: 결과 문서를 트랜잭션으로 읽고 합쳐 써서 서로 덮지 않는다(quiz.js:432~437).
9. 넘기기 두 번 누르기와 옛 공개가 지금 문항 덮기: advancing 차지(296~302)와 실시간 문서 idx 확인(258~262)으로 막힌다.
10. 키 이름: 새 Redis 키는 모두 class: 로 시작하고 Firestore 경로는 class_rooms, class_lessons 아래다. purge 의 pollKey, pollCountKey, quizKeyKey, quizBallotKey 는 polls.js:19, 108 과 quiz.js:31~32 의 실제 이름과 같다. redis 단계를 subs/tree 앞으로 옮겨 문서 id 로 키를 다시 만드는 순서도 맞다. quiz-gen 캐시 키는 `class:roomkeys:<rid>` 에 등록돼 반 정리가 지운다.
11. 조립: server.js mountApi 가 네 모듈을 `createRouter(deps)` 로 부르고, 각 모듈은 deps 에서 fb, redis, auth, now(quiz-gen 은 env, fetchImpl 기본값) 만 쓴다.
12. 요청 몸: quiz, tasks, quiz-gen 256kb, polls 16kb 로 4.5MB 아래다.

## 결함

### C1. 중간: 각자 풀기에서 원표 접수 뒤 결과 저장이 실패하고 재전송 전에 마감되면 답이 점수에서 영영 빠진다(제출 손실)

- 위치: lib/quiz.js:410(status 확인이 Lua 앞), 432~437(결과 쓰기), 359~389(finishSelf 가 원표를 읽지 않음)
- 실패 장면: 학생 답이 Lua 에서 받아져 원표에 남았는데 결과 문서 트랜잭션이 Firestore 장애로 실패한다(학생은 500). 학생이 같은 요청 식별자로 다시 보내기 전에 교사가 일찍 마감하거나 마감 시각이 지나 sync 가 돌면 status 가 closed 가 되고, 재전송은 410행에서 409 closed 로 끊겨 Lua 의 재전송 복구(2)에 닿지 못한다. finishSelf 는 원표를 읽지 않고 결과 문서에 `answers: {}` 와 reveal 만 적는다. 원표에는 답이 있는데 점수는 0 이다. D-T02-4 의 '재전송으로 복구' 는 마감 전에만 성립한다. 화면 쪽 재전송 코드는 아직 없어(public 에 reqId 사용 없음) 마감 전 복구도 보장되지 않는다.
- 재현: `node r1-self-lost.js`
  ```
  1) 첫 제출: 500 {"error":"internal","m":"Firestore 503 흉내"}
     원표 s:sab… 있음: true
  2) 교사 일찍 마감: 200 {"closed":true}
  3) 같은 요청 재전송: 409 {"error":"closed","message":"마감됐어요."}
  4) 결과 문서 answers: {} score: 0
  ```
- 고칠 방법: finishSelf 가 status 를 closed 로 바꾼 뒤 각 문항 원표(hgetall)를 읽어, 결과 문서에 없는 's:<sid>' 답을 정답 키로 채점해 트랜잭션으로 채운 다음 reveal 을 적는다(원표가 접수의 기준). 또는 답 길에서 Lua 가 2(같은 요청 재전송)를 돌려주면 status 와 무관하게 결과 문서를 채우도록 status 확인을 Lua 뒤로 옮긴다. 앞의 방법이 화면 재전송에 기대지 않아 더 확실하다. 시험: 위 장면을 tests/quiz.test.js 에 넣는다.

### C2. 중간: 실시간에서 마감 전에 시작한 답이 교사 집계 뒤에 Lua 에 닿으면 '받음' 으로 답하고 점수와 순위에서 빠진다(제출 손실)

- 위치: lib/quiz.js:403(t 를 요청 시작에 잡음), 421(Lua 에 그 t 를 넘김), 45~47(Lua 가 ARGV 시각과 '#end' 를 견줌), 221~230(closeNow 뒤 hgetall), 231, 263('#agg' 뒤 다시 집계 안 함)
- 실패 장면: 답 요청이 `t = now()` 를 잡은 뒤 속도 제한, 회차 읽기, 수업 확인, 정답 키 읽기로 Upstash와 Firestore 왕복을 4번 넘게 한 뒤에야 Lua 를 부른다. 그 사이 교사가 공개나 다음을 눌러 closeNow 가 '#end' 를 지금으로 당기고 hgetall 로 집계를 마친다. 늦게 도착한 Lua 는 ARGV 의 옛 t 가 새 '#end' 보다 작아 1(받음)을 돌려주고, 학생 화면은 accepted:true 를 받는다. 이미 '#agg' 가 1 이라 그 뒤 넘기기의 finalizeLive 는 already 로 끝나 이 답은 결과 문서에도 순위에도 들어가지 않는다. 모두 답했을 때 교사가 일찍 공개하는 흔한 진행에서 마지막 한두 명이 걸린다.
- 재현: `node r2-live-late.js` (학생 3 요청이 t 를 잡은 뒤 Lua 앞에서 기다리게 하고, 1초 뒤 교사가 공개)
  ```
  교사 공개: 200 {"answered":1}
  늦게 실행된 학생 3 답: 200 {"accepted":true,"again":false}
  다음 문항: 200
  학생 4 결과: {"0":{"ok":true,"pts":1300}} 학생 3 결과: null
  원표에 학생 3 답: true #agg: 1
  ```
- 고칠 방법: closeNow Lua 가 '#closed' 를 1 로 적고, 답 Lua 는 '#closed' 가 있으면 시각과 무관하게 -1 을 돌려준다. 그러면 closeNow 뒤 hgetall 이 그 순간까지 받은 답 전부를 보게 되고, 그 뒤 Lua 는 모두 거절된다(재전송 판정은 지금처럼 맨 앞). 각자 풀기 일찍 마감도 같은 Lua 를 쓰므로 함께 고쳐진다. 시험: 위 장면.

### C3. 중간: 넘기기 중 장애나 함수 시간 초과가 나면 advancing 표시가 남아 그 실시간 회차가 영영 다음 문항으로 못 간다(수업 중단)

- 위치: lib/quiz.js:296~302(advancing 이 null 이 아니면 차지 실패), 319~321(실패 때 풀기를 `.catch(() => {})` 로 한 번만 시도)
- 실패 장면: finalizeLive 안의 학생 결과 트랜잭션이 Firestore 일시 장애로 실패하면 catch 가 advancing 을 풀려고 update 를 한 번 부르는데, 같은 장애로 이것도 실패하면 표시가 남는다. Vercel 이 함수를 시간 초과로 끊어도 catch 가 돌지 않아 같다. 표시에는 시각이 없어 오래된 것을 알아볼 길이 없고, 그 뒤 넘기기는 from 을 주든 안 주든 모두 409 already_advanced 다. 교사는 회차를 버리고 새로 내야 하며 그때까지의 실시간 점수도 잃는다.
- 재현: `node r3-advancing-stuck.js` (결과 트랜잭션 한 번, 그 직후 advancing 풀기 update 한 번 실패, 그 뒤 장애 끝)
  ```
  넘기기(장애 중): 500 {"error":"internal","m":"Firestore UNAVAILABLE 흉내(결과)"}
  회차 문서 advancing: 0 idx: 0
  복구 뒤 넘기기 1 : 409 {"error":"already_advanced", ...}
  복구 뒤 넘기기 2 : 409 {"error":"already_advanced", ...}
  복구 뒤 넘기기 3 : 409 {"error":"already_advanced", ...}
  from 없이 넘기기: 409 {"error":"already_advanced", ...}
  ```
- 고칠 방법: 차지에 시각을 함께 적고(advancing: from, advancingAt: t), 차지 트랜잭션에서 advancingAt 이 함수 최대 시간보다 오래됐으면 버려진 차지로 보고 다시 차지하게 한다. finalizeLive 는 이미 되풀이해도 안전하므로(문항별 live[idx] 덮어쓰기, '#agg' 는 끝에) 다시 차지해 이어 해도 된다. 시험: 위 장면과 '오래된 차지 회수' 장면.

### C4. 중간: 그림 과제 제출 크기 검사가 JSON 바이트를 재서 Firestore 1 MiB 를 넘는 문서를 통과시키고, 운영에서 쓰기가 거절된다

- 위치: lib/tasks.js:18(drawingBytes 900 KiB, '제출 문서 1 MiB 상한 안'), 161(JSON.stringify 바이트로 검사), 197(tx.set)
- 실패 장면: Firestore 는 숫자 하나를 8바이트로 센다. 서버가 r4 로 줄인 좌표는 JSON 에서 7바이트("0.1234,"), 마우스와 터치의 필압 0.5 는 4바이트("0.5,")라 점 하나가 JSON 18바이트, Firestore 24바이트다. 그래서 JSON 약 690 KiB 부터 900 KiB 사이의 그림은 서버 검사를 통과하고 Firestore commit 에서 크기 초과(400 INVALID_ARGUMENT)로 거절된다. gcp.js:93~96 은 이를 502 gcp_error 로 바꿔 학생은 413 안내 대신 알 수 없는 오류를 받고, 몇 번을 다시 내도 같다. 각자 쪽 상한(300선, 선당 4500값) 안에서 색칠처럼 긴 선 100개 정도면 닿는다. 가짜 fb 는 문서 크기를 재지 않아 시험이 잡지 못한다.
- 재현: `node r4-drawing-size.js` (Firestore 공식 크기 셈법: 숫자 8, 문자열 바이트+1, 맵 필드 이름 바이트+1, 문서 이름, 32 바이트)
  ```
  선 30개 x 점 1400개: JSON 748295 B (서버 상한 921600, 통과), Firestore 1009414 B (상한 1048576, 저장됨)
  선 100개 x 점 450개: JSON 805226 B (서버 상한 921600, 통과), Firestore 1084004 B (상한 1048576, 운영 거절)
  선 300개 x 점 150개: JSON 815465 B (서버 상한 921600, 통과), Firestore 1091404 B (상한 1048576, 운영 거절)
  선 300개 x 점 165개: JSON 895322 B (서버 상한 921600, 통과), Firestore 1199404 B (상한 1048576, 운영 거절)
  ```
- 고칠 방법: Firestore 셈법으로 크기를 재는 함수(숫자 8, 문자열 바이트+1, 맵 이름 바이트+1, 배열 합)를 lib/shared/ 에 두고 제출 문서 전체가 약 1,000,000 바이트 아래일 때만 받는다. 넘으면 지금처럼 413 drawing_too_big. 가짜 fb 의 write.set 에도 같은 셈법으로 1 MiB 검사를 넣어 시험이 운영과 같게 실패하도록 한다.

## 낮음

- L1. 실시간 공개와 다음이 겹칠 때(교사 두 기기): reveal 은 advancing 이나 from 을 보지 않는다. next 가 회차 idx 를 새 문항으로 바꾼 뒤(314행) 실시간 문서를 쓰기 전(317행)에 reveal 이 새 idx 로 finalizeLive 를 부르면, 새 문항 원표가 시작하자마자 닫히고 '#agg' 가 붙는다. 그 뒤 실시간 문서는 문항을 열린 상태로 보여 주지만 모든 답이 closed 이고 공개도 다시 되지 않는다. 코드 근거만(재현 안 함). 고칠 방법: reveal 도 body.from 을 받거나 advancing 이 있으면 409. 담당 퀴즈 줄, 통합 전.
- L2. 문항 무효(void, 337~354행)는 회차 voided 를 트랜잭션 없이 읽고 쓰며 점수를 update 로 덮는다. 동시 무효 둘 가운데 하나가 사라지거나, 진행 중 finalizeLive 트랜잭션이 옛 voided 로 계산한 점수로 덮을 수 있다. 다시 무효를 누르면 고쳐진다. 담당 퀴즈 줄, 다음 회차.
- L3. 실시간 순위(256행)는 이번 문항에 답한 학생의 누적 점수만으로 만든다. 이번 문항을 건너뛴 상위 학생이 순위에서 빠진다. 결과 문서 목록 기준으로 순위를 만들 것. 담당 퀴즈 줄(E 와 함께 확인), 다음 회차.
- L4. 투표 짧은 답이 Upstash 자동 JSON 해석을 거친다(polls.js:36, 150). 'null' 이라고 적은 학생은 /mine 에서 답하지 않은 것으로 보이고, '[1,2]' 같은 답은 집계에서 '1,2' 로 바뀐다. 저장 값 앞에 접두 글자를 붙이거나 해석 끈 클라이언트로 읽을 것. 담당 투표 줄, 다음 회차.
- L5. 원표 해시를 hset 과 expire 두 번으로 만든다(quiz.js:210~211, 312~313, polls.js:112~113). expire 만 실패하고 회차 문서도 쓰이지 않으면 수명 없는 class: 키가 남고 정리 작업이 문서로 이름을 다시 만들 수 없다. 한 Lua 나 pipeline 으로 묶을 것. 담당 퀴즈와 투표 줄, 다음 회차.
- L6. 정리 작업의 removeCollection 과 removeTree 는 문서 전체를 받는 목록(pageSize 500)을 쓴다. 그림 제출(각 1 MiB 가까이, REST JSON 으로는 그보다 몇 배)이 30개인 subs 목록 한 쪽은 수십 MB 이고 gcp 호출당 20초 상한에 걸릴 수 있다. 목록에 mask(이름만)를 쓰는 것이 안전하다. 실제 규모 측정은 못 함. 담당 정리 작업 줄, 다음 회차.
- L7. quiz-gen 의 Solar 호출은 최악 45초 3번과 기다림(최대 약 150초)이다. vercel.json 에 maxDuration 이 없어 함수 상한(요금제별 기본값)을 넘길 수 있다. 캐시는 성공 뒤에만 써서 자료 손상은 없다. 남은 시간 상한 안에서 다시 시도를 끊을 것. 담당 F 와 퀴즈 줄.

## 미검증

- 실제 Firestore 와 Upstash 에서의 실행(운영 자격 증명 사용 금지). 크기 초과 거절과 트랜잭션 충돌은 공식 규칙과 코드 근거로 판정했다. 가짜 fb 는 트랜잭션을 한 줄로 세워 돌리므로 실제 잠금 충돌과 ABORTED 다시 시도는 시험으로 확인하지 못했다.
- Vercel 요금제의 실제 함수 시간 상한(L7, C3 의 시간 초과 경로).
- 화면 쪽 퀴즈 답 재전송(reqId 유지)은 아직 화면 코드가 없어 확인할 대상이 없다.
