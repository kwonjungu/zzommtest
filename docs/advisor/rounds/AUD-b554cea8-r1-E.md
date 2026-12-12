판정: FAIL
후보: b554cea8a6e72ca8

# E 통합과 회귀 감사 (사전 감사 1회차, A01 C-A01-5)

기준 커밋 988458e 와 커밋 안 된 변경 전체(추적 수정 21개, 미추적 파일 포함 69개 바뀐 파일)를 대상으로 했다. 후보 id 는 `.claude/skills/class-audit/scripts/candidate.js` 로 다시 계산해 `b554cea8a6e72ca8` 와 같음을 확인했다. 계약(TEAMS-CONTRACT.md, T02-advisor.md 작업 줄 C-T02-1 부터 C-T02-13)과 코드를 먼저 혼자 읽은 뒤 구현 보고서 T1-A, B, C, E, F, I, J, Q1, Q2, Q3 와 T2-A, B, C, F, I, J, K, L, Q 를 대조했다. 저장소는 고치지 않았고, before 와 after 비교는 모두 격리 임시 폴더에서 했다.

## 확인한 것

### 1. 시험 전체
- `npm test`: tests 202, pass 202, fail 0, skipped 0 (약 18초). T2-Q 보고의 202 와 같다.
- `node --test tests/phase2-rules.test.js` 를 따로 돌려 에뮬레이터가 실제로 떴는지 봤다. 하위 시험 11개가 각각 0.1 초에서 2.3 초 걸리며 통과, skipped 0. 건너뛴 통과가 아니다.
- `node scripts/sim30.js`: 서버 호출 1410번 모두 성공, 429 0. 다만 이 흉내는 heartbeat 와 손들기(lib/people)만 돌리고 과제, 투표, 퀴즈는 넣지 않는다. 새 기능의 비용 수치는 이 결과로 말할 수 없다(비용 감사 몫).

### 2. 실제 조립(server.js mountApi) 시험
`server.js:38` 의 라우터 목록은 rooms, lessons, strokes, people, tasks, polls, quiz, quiz-gen 여덟이다. tests/server.test.js 는 앞의 넷만 흐름으로 돈다. 그래서 격리 폴더에 스크립트(`scratchpad/audit-b554cea8-r1/E/mount-int.js`)를 만들어 **실제 server.mountApi, 실제 lib/auth.js, 실제 lessons.assertLessonWritable** 과 tests/fakes 의 가짜 저장소로 끝까지 돌렸다. 23개 확인이 모두 기대대로 나왔다.

| 확인 | 결과 |
|---|---|
| 과제 만들기, PATCH 고치기, 글 제출, 칭찬 도장 | 201, 200, 201, 200 |
| 각자 판서 한 획 뒤 그림 제출 | 201 |
| 투표 만들기, 답, 내 답, 교사 집계, 공개 | 201, 200, 200 answered, 200, 200 |
| 퀴즈 원본, 각자 풀기 회차와 답, 실시간 회차 | 201, 201, 200 correct, 201 이고 실시간 회차 문서에 items 없음 |
| 문항 만들기: confirmed 없음 | 400 confirm_required |
| 문항 만들기: confirmed 있음, 열쇠 없음 | 503 no_ai |
| 수업 닫은 뒤 그림 제출 | 409 lesson_closed |
| 수업 닫은 뒤 투표 내 답 조회 | 409 lesson_closed |
| 수업 닫은 뒤 글 과제 다시 내기 | 201(반 자료라 계속, D-T02-3 대로) |
| 없는 경로 | 404 |

라우터마다 앞에 붙은 `router.use(express.json)` 은 첫 라우터(rooms, 256kb)가 이미 몸을 읽어 뒤 라우터의 한도 차이가 영향을 주지 않는다. 새 라우터에 경로 전체를 가로채는 전역 미들웨어(auth 등)는 없다.

### 3. 서버 연결과 화면 연결(따로 판정)

| 기능 | 서버 연결 | 화면 연결 |
|---|---|---|
| 과제 | 됨. mountApi 에 있고 위 조립 시험 통과. `public/api.js` 의 teacherPost, teacherPatch, studentCall 경로와 몸 모양이 lib/tasks.js 와 맞음 | 안 됨. `public/tasks.js` 를 import 하는 화면 파일이 없다(teacher.js, student.js, lesson.js 의 import 는 ui, api, consent, qr, lesson, draw, shapes, seats 뿐) |
| 투표 | 됨. 경로 6개 모두 조립 시험 통과. public/polls.js 는 ctx.call 을 받아 쓰고 api.js 의 teacherCall, studentCall 이 그 모양과 맞음 | 안 됨. public/polls.js 를 import 하는 곳 없음 |
| 퀴즈(lib/quiz.js, lib/quiz-gen.js) | 됨. **그러나 미승인 경로가 운영 조립에 켜져 있음(결함 E-1)** | 안 됨. public/quiz-game.js, public/quiz-extract.js 를 import 하는 곳 없음 |

화면 미연결 자체는 T02 의 '두 번째 작업 묶음, 화면 합류'(C-T02-11) 순서와 맞고, 화면이 연결됐다고 주장한 보고서도 없으므로 결함으로 세지 않는다.

### 4. 덮어쓰기(여러 갈래가 고친 파일)
- `public/style.css`: T1-C 의 끊김 칸 대비 개선이 T02 검토 때 `opacity: .55` 로 사라졌던 것이 263행에서 굵은 점선과 parch 바탕으로 복구됨. 262, 264행 상태 글과 나감, 안 들어옴 칸 글자색 var(--ink-80). T1-B 의 변수와 클래스, T1-A 가 요청한 narrow, row-between, input-short, btn-kid, btn-warn, live-tag, seats-table 이 남아 있음.
- `public/teacher.js:198~221`: T2-A 의 th scope=row, td.actions, caption 과 T1-A 의 동선이 함께 남음. T02 가 지적한 teacher.js:199 와 style.css 의 단추 칸 클래스 불일치는 190행에서 td.actions 와 td.row 를 함께 받아 해소.
- `public/lesson.js`: T1-F 의 meta.scope 전송(47행), T1-B 클래스 이전(board-col 등 7곳, 남은 인라인 style 은 68행 판서 색 데이터 하나), T1-F 의 wrong_mode 안내(60행), T2-F 의 모드 전환 때 cancelStroke(140행)가 모두 살아 있음.
- `public/draw.js`: T1-F 의 createSendQueue, takeBatch 위에 T2-F 의 inflight 분리(29, 41~53행)가 얹혀 있음.
- `public/student.js:33`: 틀린 글자 모두 알림(T2-A) 반영.
- `public/api.js`: 208행 studentCall 한 번만 선언(T02 의 중복 선언 해소). 일부러 같은 이름을 하나 더 붙인 사본에 `node --check` 를 돌려 SyntaxError 로 잡히는 것을 확인해, public-syntax 시험이 이 재발을 막는다는 것도 확인했다.
- `tests/people.test.js`: 외부 CSS 를 읽는 회귀 시험 2개(끊김 투명도, 대비 4.5:1)가 추가됨. 다만 판별기 구멍이 있다(결함 E-3).

### 5. 문법, 모듈, CSS
- public/*.js 15개 모두 `node --check` 통과(npm test 안 public-syntax 15개). games/astray 의 game.js, maze.js, textures.js 도 따로 --check 통과.
- 모듈 연결: Node 에서 public/*.js 15개를 각각 동적 import 했다. 14개 성공, app.js 는 연결 뒤 실행 단계에서 브라우저 전역 `location` 이 없어 멈춤(연결 자체는 통과). 없는 export 를 import 하는 곳은 없다.
- CSS: public/*.js 가 쓰는 클래스 105개를 style.css(주석 제거 뒤)와 대조해 정의 없는 것 0개. T2-B 의 '106개 중 0개'와 사실상 같다. 과제(task-*), 투표(poll-*) 클래스 정의 있음.

### 6. 새 시험이 고치기 전 코드에서 실패하는가
`scratchpad/backup-162346`(HEAD 988458e, T02 작업 전 추적 변경과 미추적 파일 묶음)으로 격리 폴더 `E/pre` 에 T02 이전 상태를 다시 만들었다(lib/tasks.js 에 lessonOpen 0회, lib/purge.js 에 pollKey 0회, draw.js 에 draftScope 0회로 T02 이전임을 확인). 거기에 지금의 시험 파일만 넣어 돌렸다.

| 시험 파일 | 고치기 전 실패 | 비고 |
|---|---|---|
| tasks.test.js | 새 4개 모두 실패(9, 10, 11, 12) | **T2-I 화면 시험 2개**: 그대로 돌리면 백업의 api.js 중복 선언 문법 오류로 실패해 근거가 약하다. 그래서 api.js 를 지금 것으로 바꾸고 다시 돌렸더니 `drawingSvg is not a function`, `liveTaskIds is not a function`. 이어서 옛 drawingSvg 를 그대로 export 만 붙여 돌리자 `세로가 틀 안(높이 0.75)에 들어와야 함: 0.5,0.95 0.6,0.9` 로 **동작 때문에** 실패. 구독 시험은 옛 화면의 '과제마다 구독'을 흉내 낸 대체 함수로 `실시간 구독은 10개 이하(받은 30)` 실패 |
| purge.test.js | **T2-L 새 4개 모두 실패**(10 은 `purgeMod.pollKey is not a function`, 11~13 은 실제 키가 남아 deepStrictEqual 실패) | 10 은 이름 대조 시험이라 함수가 없어서 실패하는 것이 맞는 실패다 |
| polls.test.js | 5개 실패(10, 11, 14, 15, 16) | T2-J 는 4개라 했으나 다른 반 조회(11)도 고치기 전 실패 |
| quiz.test.js | 9개 실패(Q2-10 고친 시험 포함, T02 새 시험 8개) | T2-Q 보고와 같음 |
| quiz-gen.test.js | 새 3개 실패 | |
| board.test.js | D-T02-2 새 4개 실패 | T2-F 보고와 같음 |

가짜 함수가 결함을 가리는지: tasks, polls, quiz 시험이 가짜 auth 를 쓰는 부분이 있으나, 위 2번의 실제 auth 와 실제 lessonGuard 조립 시험에서 닫힌 수업 그림 제출과 내 답 조회가 똑같이 409 로 막혀 가려진 결함은 찾지 못했다.

### 7. 보고서 주장 대조
T1-A, B, C 의 클래스와 초점, aria-disabled, measure, role group, SEATS_CSS 비움, index.html skip 링크, T1-F 의 대기열 범위, T1-I, J 의 경로 목록, T1-Q1, Q2, Q3 의 경로와 sandbox, T2-A 부터 T2-Q 까지의 '고친 것' 항목을 코드에서 하나씩 찾았다. 코드에 없는 주장은 찾지 못했다. 계약에는 있으나 하지 않은 것은 결함 E-1, E-4, E-5 로 적는다.

## 결함

### E-1 (중간) 미승인 퀴즈 경로가 운영 조립에 무조건 켜져 있음 — C-T02-9 미이행
- 위치: `server.js:38` 라우터 목록에 `./lib/quiz`, `./lib/quiz-gen` 이 조건 없이 들어 있다. 두 모듈에도 환경 변수 스위치가 없다(`lib/quiz.js:129`, `lib/quiz-gen.js:146` 의 createRouter 는 켜고 끄는 인자가 없음).
- 계약: T02 C-T02-9 는 '미승인 퀴즈 경로가 운영에서 활성화되지 않도록 분리한다', D-T02-4 는 'Q03 기준에 맞춘 뒤 합류'. T03 의 D-T03-6 도 같은 것을 다시 지적했고 아직 그대로다. 통합 담당 보고(T02-claude.md)는 없다.
- 실패 장면: 이 후보를 배포하면 동의한 교사 누구나(반 만들기는 모든 구글 계정에 열림, HANDOFF U-01-2) 퀴즈 원본 만들기, 회차 배포, 학생 답 받기를 운영 Redis 와 Firestore 에 쓸 수 있다. `docs/HANDOFF.md` 에 운영과 미리보기 환경에 UPSTAGE_API_KEY 가 이미 들어가 있다고 적혀 있어 `POST /api/rooms/:rid/quiz/generate` 가 채팅에 노출된 임시 열쇠로 Solar 를 실제 호출한다. quiz-gen 에는 속도 제한도 없다(`lib/quiz-gen.js:18` LIMIT 에 요청 한도 없음, incrEx 호출 없음).
- 재현: `node mount-int.js <저장소>` 출력 `PASS | 퀴즈 원본 201(라우터가 운영 조립에 켜져 있음)`, `PASS | 각자 풀기 회차 201`, `PASS | 실시간 회차 201`. 같은 조립에서 env 에 열쇠를 넣자 요청이 외부 호출 단계까지 가서 `503 ai_unavailable` 로 끝났다(가짜 열쇠라 거절됨).
- 고칠 방법: 통합 담당이 `CLASS_QUIZ=1` 같은 명시 스위치가 있을 때만 quiz, quiz-gen 을 routers 에 넣고, 기본은 꺼 둔다. 꺼졌을 때 `/api/rooms/:rid/quiz*` 가 404 인지, 켰을 때만 201 인지 tests/server.test.js 에 두 경우를 더한다. quiz-gen 에는 교사별 분당 한도를 둔다.

### E-2 (낮음) public/api.js 의 quizGenerate 가 서버가 요구하는 confirmed 를 보내지 않음
- 위치: `public/api.js:210` 은 `{ text, grade, kinds }` 만 보낸다. `lib/quiz-gen.js:160` 은 `confirmed === true` 가 없으면 400.
- 실패 장면: 화면을 연결하면 문항 만들기가 늘 400 confirm_required 로 끝난다. 지금은 부르는 곳이 없어(화면 미연결) 낮음.
- 재현: 조립 스크립트에서 api.js 와 같은 몸으로 보냈을 때 `400 confirm_required`.
- 고칠 방법: 통합 담당이 `quizGenerate(rid, text, grade, kinds, confirmed)` 로 받아 확인 단추를 누른 뒤에만 `confirmed: true` 를 싣게 한다. 화면 합류(C-T02-11) 전에.

### E-3 (낮음) 좌석 대비 회귀 시험의 CSS 판별기가 주석 뒤 규칙을 못 봄
- 위치: `tests/people.test.js:217~225` 의 `rule()` 은 주석을 지우지 않고 `([^{}]+)\{` 앞부분을 셀렉터로 잘라 비교한다. 바로 앞에 주석이 있는 규칙은 셀렉터가 `/* ... */ .seat--stale` 이 되어 빠진다. T2-B 가 '규칙 뒤 같은 줄 주석을 다음 셀렉터로 읽어 .seat--stale 규칙을 못 찾던 문제'를 CSS 쪽 주석 위치를 옮겨 피했을 뿐 시험은 그대로다.
- 실패 장면(시험이 실제와 다른 결과를 보장): 격리 사본 `E/mut` 의 style.css 끝에 `/* 나중에 덧붙인 규칙 */` 다음 줄 `.seat--stale { opacity: .55; }` 를 더하면, 실제로는 T02 때와 같은 투명도 회귀인데 `node --test tests/people.test.js` 가 `pass 14, fail 0`. 주석 없이 덧붙이면 12번이 실패해 잡는다.
- 고칠 방법: C 줄이 `rule()` 첫 줄에서 `css.replace(/\/\*[\s\S]*?\*\//g, '')` 로 주석을 지운다. 디자인과 접근성 커밋 단위(C-T02-12 의 2번) 전에.

### E-4 (낮음) '전체 화면 모듈 연결 시험'이 시험 묶음에 없음
- 위치: C-T02-9 는 '전체 화면 모듈 연결 시험을 유지한다'고 했으나 tests/ 에는 `node --check`(public-syntax.test.js)만 있다. --check 는 같은 이름 두 번 선언은 잡지만, 없는 export 를 import 하는 오류는 잡지 못한다(연결 단계 오류).
- 지금 상태: 이번 감사에서 손으로 15개 모듈을 import 해 연결 오류 0을 확인했으므로 현재 결함은 없다. 화면 합류 때 tasks.js, polls.js 를 붙이면서 생길 수 있는 오류를 시험이 못 잡는다.
- 고칠 방법: 통합 담당이 public/*.js 를 브라우저 전역 없이 연결만 하는 시험(vm.SourceTextModule 의 link, 또는 전역 몇 개를 흉내 낸 동적 import)을 public-syntax.test.js 옆에 둔다.

### E-5 (낮음) 설계서 반영과 차례 기록 누락
- T02 '설계서 고칠 곳'(7-1 획 시작 때 범위 고정, 7-3 그림 제출과 수업 종료, 8장 실제 비용, 9장 새 Redis 자료 삭제 범위, 12장 통합 순서)이 docs/DESIGN.md 에 없다. 이번 후보의 DESIGN.md 변경은 1-1 표 한 줄(핵심 활동)뿐이다.
- T02 '다음 차례 조건'의 `T02-claude.md`(명령별 결과, 변경 파일, 시험 출력, 미해결)가 없다. 그래서 C-T02-9(통합 담당) 결과를 보고서로 대조할 수 없었다.
- 고칠 방법: 통합 담당이 커밋 전에 두 문서를 채운다. 코드 결함은 아니다.

### 참고(결함 아님)
- `tests/tasks.test.js` 의 구독 범위 시험은 순수 함수 liveTaskIds 만 본다. 실제 구독 배선(public/tasks.js 의 syncSubs)은 코드로 읽어 확인했으나(살아 있는 과제만 watchDoc, 닫힌 과제는 한 번 읽고 끊음, 대기 중 상태 null 처리 포함) 시험으로 덮이지 않는다. 화면 합류 때 가짜 api 로 구독 수를 세는 시험을 권한다.
- T2-L 이 밝힌 대로 Redis 원표를 만든 뒤 Firestore 문서 쓰기가 실패하면 정리 작업이 키 이름을 다시 만들 수 없어 수명(31일, 40일)으로만 사라진다(`lib/polls.js:109~112`, `lib/quiz.js` 배포). D-T03-6 에서 이미 다룬 사안이라 저장소 감사 몫으로 둔다.

## 미검증
- 실제 브라우저 화면: 과제, 투표, 퀴즈 화면은 어느 화면에도 붙지 않아 브라우저로 볼 대상이 없다. 디자인 복구의 실제 화면 비교와 Astray CSP 변경 뒤 로드는 화면 감사(D) 몫이고 여기서는 보지 않았다.
- 운영 환경의 실제 Firestore 트랜잭션 순서와 Upstash 동작: 가짜 저장소 통과만 확인했다.
- 30명 비용: sim30.js 가 새 기능을 포함하지 않아 수치를 내지 않았다.

## 부수 효과 알림
조립 스크립트에서 'UPSTAGE_API_KEY 가 있으면 외부 호출까지 가는가'를 보려고 env 에 가짜 열쇠 문자열을 넣었는데, 이때 lib/quiz-gen.js 가 기본 주소(api.upstage.ai)로 요청 한 번을 실제로 보냈을 수 있다. 보낸 글은 '광합성은 식물이 빛으로 양분을 만드는 일이다.' 를 세 번 이은 시험 문장이고 학생 정보와 진짜 열쇠는 없었다. 응답은 503 ai_unavailable(인증 거절 또는 연결 실패로 매핑)이었다. 다음 감사부터는 fetchImpl 을 가짜로 넣어 외부로 나가지 않게 해야 한다.

## 격리 폴더 산출물
`C:/Users/권준구/AppData/Local/Temp/claude/s/979546733521/scratchpad/audit-b554cea8-r1/E/` 아래 mount-int.js(실제 조립 시험), css-check.js(클래스 정의 대조), pre/(T02 이전 상태 재구성과 before 시험), mut/(E-3 변이 시험), dup/(중복 선언 --check 확인).
