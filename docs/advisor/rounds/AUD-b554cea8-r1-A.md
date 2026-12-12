판정: PASS
후보: b554cea8a6e72ca8

# A 보안과 권한 사전 감사 1회차

- 기준: 커밋 988458e 와 커밋하지 않은 변경(`git status -uall`, `git diff 988458e`). 새 서버 모듈 lib/tasks.js, lib/polls.js, lib/quiz.js, lib/quiz-gen.js 와 public/quiz-game.js, public/games/astray/ 는 모두 기준 커밋에 없는 새 파일이고, rules/firestore.class.rules 는 기준 커밋과 같다. server.js 는 네 라우터를 mountApi 에 더한 한 줄만 바뀌었다.
- 감사 초점: 아스트라 A01 C-A01-1, T02 D-T02-3, D-T02-4. 실시간 퀴즈 문항과 각자 풀기 정답이 반 공통 문서에 들어가지 않는지, 닫힌 수업 접근 차단, 학생별 접근 증거.
- 순서: 계약과 설계(T02-advisor, A01-advisor), 대상 코드, 기준 목록(references/security.md)으로 혼자 검토하고 재현을 돌린 뒤에 T2-Q, T2-K 구현 보고서를 대조했다. 저장소 파일은 이 보고서 말고는 고치지 않았고 git 상태도 바꾸지 않았다.
- 재현 스크립트는 격리 임시 폴더에 두었다: `C:/Users/권준구/AppData/Local/Temp/claude/s/979546733521/scratchpad/audit-b554cea8-r1/A/repro.js`, `game-bridge.mjs`.

## 1. 확인한 것

### 1-1. 시험 전체
- `node --test tests/*.test.js`: 202개 통과, 실패 0, 건너뜀 0.
- `node --test tests/phase2-rules.test.js`(로컬 Firestore 에뮬레이터, 데모 프로젝트 id, firebase-tools 와 Java 21 있음): 하위 시험 12개 통과, 건너뜀 0. 에뮬레이터 프로세스는 끝난 뒤 남지 않았다.

### 1-2. 실제 출입 확인(lib/auth.js createAuth)으로 붙인 재현
기존 tests/quiz.test.js 등은 tests/fakes/fake-auth.js 를 쓰는데, 이 가짜의 student() 는 권한 문서의 ver 와 sid 를 보지 않고 ownRoom() 은 동의 판 번호를 보지 않는다. 그래서 가짜 시험 통과를 출입증 무효와 동의 확인의 증거로 쓰지 않고, 실제 createAuth 에 가짜 저장소(tests/fakes/fake-fb, fake-redis)와 구글 확인 대역만 꽂아 네 라우터를 운영과 같은 순서로 붙여 돌렸다. 명령은 `node repro.js C:/Users/권준구/Desktop/zzoom-class`, 결과 26줄 모두 OK.

| 번호 | 장면 | 결과 |
|---|---|---|
| 1a | 실시간 회차 문서(반 학생이 읽음) | `items` 없음. qid, mode, status, title, count, lid, seconds, idx 만 |
| 1b | 첫 문항 시작 뒤 실시간 문서 `class_lessons/{lid}/quiz/live` | 지금 문항 하나(type, q, choices)만. answer, explain 없음. 다음 문항 글 없음 |
| 1c | 실시간 마감 전 학생 답 응답 | `{"accepted":true,"again":false}` 정오 없음 |
| 1d | 실시간 마감 전 students/{sid} | 문서 없음(정오는 문항 마감 집계 때 처음 적힘) |
| 1e | 아직 열지 않은 다음 문항에 미리 답 | 409 not_current |
| 1f | 교사 공개 뒤 실시간 문서 | answer, explain, 순위는 nick 과 score 두 칸만 |
| 1g | 공개 뒤 같은 문항 새 답 | 409 closed |
| 1h | 손으로 닫은 수업의 실시간 답 | 409 lesson_closed |
| 2a, 2e | 각자 풀기 회차 문서(배포 때와 마감 뒤) | 문제와 보기만. answer, explain, reveal 없음 |
| 2b | 각자 풀기 마감 전 응답 | `correct` 만. 정답과 해설 없음 |
| 2c | 마감 전 학생이 sync 로 공개 시도 | 409 run_open |
| 2d | 수업이 닫힌 뒤 각자 풀기 답 | 받음(반 자료, D-T02-3 결정대로) |
| 2f | 마감 뒤 공개 | 답 낸 학생과 답 안 낸 학생 모두 자기 students/{sid}.reveal 에만 |
| 2g | 원본(교사만 읽음)과 students 아래를 뺀 모든 문서 전수 | reveal, explain, answer 칸이 한 곳도 없음 |
| 3 | 퇴장(ver 올림), 번호 양도(sid 바뀜) 뒤 옛 출입증 | 퀴즈 답, sync, 투표 답, 내 답 조회, 과제 제출 모두 401 |
| 3 | 24시간 막힘 | 위 다섯 경로 모두 403 |
| 4 | 손으로 닫음, 3시간 자동 닫기 | 투표 답, 투표 내 답 조회, 그림 과제 제출 모두 409 lesson_closed |
| 5a | 다른 반 학생 | 퀴즈 답, sync, 투표 답, 내 답, 과제 제출 모두 403 |
| 5b | 다른 반 교사 | 퀴즈 원본, 배포, 공개, 무효, 투표 집계, 투표 공개, 과제 만들기, 문항 만들기 모두 403 |
| 5c | 동의 판 번호가 옛 판인 반 주인 | 퀴즈 원본, 무효, 투표 만들기, 집계, 과제 만들기, 문항 만들기 모두 403 consent_required |
| 5d | 구글 ID 토큰 검증 실패 | 401 |
| 6 | 투표 마감 뒤 공개 전 문항 문서 | result, counts, total 없음 |

구글 ID 토큰 자체의 aud, iss, exp, kid, sign_in_provider 검증은 이번 변경이 건드리지 않은 lib/google-id.js 몫이고 tests/google-id.test.js 가 통과했다. 새 라우터는 모두 같은 auth.teacher() 를 거친다(lib/quiz.js:134, lib/polls.js:91 등, lib/tasks.js:64, lib/quiz-gen.js:155).

### 1-3. 코드 대조
- 실시간 문항 위치: 배포 때 공개 부분(pub)은 Redis 정답 키 `class:quiz:{rid}:{qid}:{runId}:key` 에만 넣고(lib/quiz.js:204-205), 회차 문서에는 self 일 때만 items 를 둔다(lib/quiz.js:192). 다음 문항 때 그 문항 하나만 실시간 문서로 낸다(lib/quiz.js:316-317). 정답은 finalizeLive 가 원표 마감을 당긴 뒤에만, 실시간 문서가 아직 그 회차의 그 문항일 때만 적는다(lib/quiz.js:221, 258-262).
- 각자 풀기 공개: finishSelf 는 일찍 마감이면 모든 원표 '#end' 당기기가 성공해야만 다음으로 가고(lib/quiz.js:364-371), status closed 를 먼저 쓴 뒤 reveal 을 students/{sid} 에만 쓴다(lib/quiz.js:372-386). 회차 문서에는 revealedAt 시각만 남는다.
- 닫힌 수업: 투표 답과 내 답 조회는 assertLessonWritable(lib/polls.js:122, 148), 실시간 답은 guard(lib/quiz.js:414), 그림 과제는 트랜잭션 밖 lessonOpen 과 트랜잭션 안 lessonOpen, liveLid 일치, 쪽 세대 재확인(lib/tasks.js:152, 182-184)으로 막는다. 각자 풀기와 글 과제는 반 자료라 수업과 무관하게 열려 있다(D-T02-3 결정대로).
- 학생 출입: 모든 학생 경로가 auth.student()(checkPass: 24시간 막힘, 권한 문서 ver 와 sid 대조)를 거치고, 반 경계는 `req.student.rid === rid`(lib/quiz.js:393, 404, lib/tasks.js:135) 또는 guard 의 lesson.rid 대조(lib/lessons.js:24)로 본다. 그림 사본은 자기 sid 경로(`class_lessons/{lid}/mine/{sid}`)에서만 읽는다(lib/tasks.js:153).
- 브라우저 직접 쓰기: 규칙의 class_ 아래 모든 match 가 `allow write: if false` 이고, public/ 의 수업 코드에 setDoc, addDoc, updateDoc, deleteDoc, writeBatch, runTransaction 이 없다.
- 규칙(rules/firestore.class.rules): 퀴즈 원본은 교사만(50-52행), 회차는 반 학생(53-55행), students/{sid} 는 clMe(56행), 실시간과 투표는 수업 토큰과 liveLid 일치(75-80, 86-88행). 에뮬레이터 시험이 남의 제출과 결과, 퀴즈 원본, 다른 반, 퇴장, 코드 재발급, 번호 양도, 수업 종료, 다른 수업, 토큰 만료, 쭘 토큰, 권한 문서 직접 읽기를 모두 확인했다. 회차 문서와 실시간 문서는 규칙상 반 학생 모두가 읽으므로 보호는 자료 배치에 달려 있고, 위 1a, 1b, 2a, 2e, 2g 로 배치가 맞음을 확인했다.
- 투표 집계: 원표는 Redis 해시에만 있고 공개 단추를 눌러야 문항 문서에 result 가 생긴다(lib/polls.js:183). 학생 화면(public/polls.js)은 질문과 보기와 짧은 답을 esc() 로 거쳐 그린다.
- 미니 게임: quiz-game.js 는 sandbox 를 allow-scripts 하나만 주고, 받는 쪽은 `ev.source === frame.contentWindow && ev.origin === 'null'` 일 때만 받는다(public/quiz-game.js:22, 40). 게임 쪽은 host 가 없거나 모양이 틀리면 받지도 보내지도 않는다(public/games/astray/game.js:11-14, 29, 173-175). CSP 는 `script-src 'self'`, `connect-src 'none'` 이고 unsafe-inline 이 스크립트에는 없다(index.html:7). 게임에는 진행 신호 세 가지만 가고 문제와 정답은 가지 않는다.
  다리 논리를 DOM 대역으로 돌린 결과(`node game-bridge.mjs ...`): 다른 창이나 출처 있는 문서가 보낸 ready 는 무시(ready 0), stepFor 는 `{accepted:true}`, `{correct:false}`, `{revealed:true, ok:false}`, 섞인 값에 false, `{correct:true}` 와 `{revealed:true, ok:true}` 에만 true. 실시간 마감 전 접수 값으로는 게임이 움직이지 않는다.
- 로그와 비밀: 새 모듈 네 개에 console 출력이 없고 출입증 원문을 저장하거나 응답에 싣지 않는다.

### 1-4. 구현 보고서 대조(독자 검토 뒤)
T2-Q 의 고친 내용(실시간 회차에 문항 없음, students/{sid} 에만 공개, 마감 실패 때 공개 안 함, 재전송 복구, 진행 경합, 순위 별명, 형식 통일, 게임 출처와 CSP)과 T2-K 의 규칙 시험 표는 위 재현과 어긋나는 곳이 없었다. 다만 '고치기 전 실패'는 이 파일들이 기준 커밋 988458e 에 없어(`git cat-file -e 988458e:lib/quiz.js` 실패) 같은 스크립트로 직접 대조할 수 없었다. 대체 증거로 T02-advisor D-T02-4 의 아스트라 재현(시작 전 실시간 회차 문서에 문항 3개, 조기 마감 중 Redis 오류 때 공개 200 뒤 새 답 200)과 지금 코드의 반대 결과(1a, tests/quiz.test.js 'T02: 일찍 마감 중 Redis 오류면 정답을 공개하지 않고...' 통과)를 적는다.

## 2. 결함

중간 이상 결함은 없다. 낮음 두 개.

### L1(낮음) 퀴즈 무효 경로에만 교사 속도 제한이 없다
- 위치: lib/quiz.js:337-354. 같은 파일의 다른 교사 경로는 모두 `rate(req.teacher.uid, 'quizT', RATE.teacherPerSec)` 를 먼저 부른다(157, 168, 182, 284, 326행).
- 장면: 반 주인 교사(동의 완료)만 부를 수 있으므로 남의 자료 노출이나 권한 우회는 없다. 다만 한 번 부를 때마다 결과 문서 목록 읽기와 학생 수만큼 쓰기, 실시간이면 순위 계산이 일어나므로 반복 호출을 막을 장치가 빠져 있다.
- 고칠 방법: 다른 교사 경로와 같이 첫 줄에 rate 를 부른다. 담당 퀴즈 서버 줄, 통합 전.

### L2(낮음) 게임 페이지를 최상위로 직접 열면 격리가 없다
- 위치: public/games/astray/index.html. 격리는 부모가 iframe 에 sandbox 를 붙일 때만 생긴다.
- 장면: 누군가 `/games/astray/index.html` 을 주소창으로 직접 열면 Three.js, Box2DWeb 같은 제3자 코드가 수업 앱과 같은 출처에서 돈다. 지금은 주소 인자 host 만 읽고 그 값도 출처 모양 검사를 거치므로 주입 경로는 찾지 못했다. 방어를 한 겹 더하는 권고다.
- 고칠 방법: 서버(또는 vercel.json 머리글)가 `/games/` 아래 응답에 `Content-Security-Policy: sandbox allow-scripts` 머리글을 붙여, 직접 열어도 출처 없는 문서가 되게 한다. 담당 게임 줄, 통합 뒤 다음 회차까지.

### 참고(결함 아님)
- 각자 풀기 답의 마감 판정 시각은 Redis 서버 시각이 아니라 요청이 도착한 순간의 앱 서버 시각(lib/quiz.js:403, 421)이다. 교사가 마감하기 전에 도착한 요청은 Lua 실행이 마감 뒤에 되어도 받는다. 도착 시각이 마감 전이므로 학생이 공개된 정답을 보고 낸 답이 아니고, 정답이 새는 길은 아니다. 주석(13행)의 '서버 시각' 은 '앱 서버가 요청을 받은 시각' 으로 읽어야 한다.
- 수업이 닫힌 채로 남은 실시간 회차는 status open 으로 남는다. 학생 답은 guard 로 막히고 실시간 문서는 규칙으로 막혀 보안 영향은 없다. 화면이나 저장소 감사가 볼 일이다.
- 투표 짧은 답은 공개 때 글 그대로(누가 냈는지 없이) 반 전체에 보인다. 설계대로이며 개인정보 판단은 B 감사 몫이다.

## 3. 미검증
필수 검증 가운데 못 한 것은 없다. 아래는 이 역할 밖이거나 이번 초점 밖이라 따로 적는다.
- 퀴즈와 게임은 아직 학생 화면에 연결되어 있지 않다(public 에서 mountGame, stepFor 를 부르는 곳 없음, api.js 에는 quizGenerate 만). 실제 브라우저에서 sandbox 문서의 CSP 'self' 로딩과 게임 동작은 보지 않았다(D 화면 감사 몫).
- 운영 Firestore 에 게시된 규칙과의 일치는 보지 않았다(운영 자격 증명과 rules/check.js 는 쓰지 않는 규칙).
- 기준 목록 8항(학생 코드 원문, 틀린 코드 속도 제한)은 이번 변경 파일이 건드리지 않아 다시 재지 않았다. 기존 tests/rooms.test.js 통과만 확인했다.
