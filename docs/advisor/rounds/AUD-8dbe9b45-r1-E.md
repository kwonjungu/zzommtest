판정: PASS
후보: 8dbe9b45efcc1eae

# E 통합과 회귀 감사 (2일차 1회차)

기준 커밋 3b5612d(가지 feat/phase1). `node .claude/skills/class-audit/scripts/candidate.js` 로 다시 계산해 후보 8dbe9b45efcc1eae, 바뀐 파일 0개(미추적은 보고서 폴더 `_workspace/` 뿐)임을 확인했다. 그래서 감사 대상은 커밋된 3b5612d 자체이고, 갈래를 합친 범위인 3cbbb6e..3b5612d(코드 66개 파일, 2,869줄 추가, 692줄 삭제)를 통합 관점에서 봤다. 3b5612d 와 그 앞 두 커밋은 문서만 바꿨으므로 코드는 b7133f1 과 같다. 저장소는 고치지 않았고 시험은 작업 폴더 밖 임시 폴더에서 했다.

## 확인한 것

### 1. 합치기 커밋과 덮어쓰기
- 합치기 커밋 4개(4eb9657 ui/quiz, 5f09281 ui/entry, adbc5aa ui/question, c78208c ui/monitor)를 `git show --cc` 로 봤다. 네 개 모두 충돌 해결 흔적이 없는 깨끗한 합치기다(합친 결과가 두 부모와 다른 줄 0).
- 갈래 커밋마다 그 변경이 지금 HEAD 에 살아 있는지 봤다. 방법: 커밋 diff 를 HEAD 에 거꾸로 적용 검사(`git apply -R --check`)하고, 실패한 파일은 `git diff <갈래 커밋> HEAD` 로 뒤에 들어온 변경이 앞 변경을 지웠는지 줄 단위로 읽었다.
  - ui/entry(15f3f38): app.js 첫 화면 큰 단추 둘, student.js 의 HINT, entry-go, 틀린 코드 남겨 두고 골라 두기(`codeView(code, ...)`, `inp.select()`), 기다리기 화면 문구가 모두 남아 있다. 뒤 커밋(a231bba, 0c869db)은 쭈미 그림과 동의 안내 문구('질문에 낸 답')만 더했다. teacher.js 는 거꾸로 적용 검사가 그대로 통과(변경 그대로 있음).
  - ui/question(40b0b0a): teacher-question.js, polls.js, material-upload.js 변경이 남아 있고, 0c869db 는 `class:answered` 알림(tell) 세 줄만 더했다.
  - ui/quiz(e9bba32): lib/quiz.js, lib/tasks.js 는 주석 낱말(견주다를 비교하다로)만 바뀌었고, lib/quiz-gen.js 는 0c869db 의 q2 지침이 위에 얹혔다. e9bba32 의 개인정보 가리기 등 고친 것은 그대로 있고 관련 시험이 통과한다.
  - ui/monitor(69cc3b8): monitor.js, ui-monitor.css, monitor.test.js 는 뒤에서 아무도 고치지 않았다(거꾸로 적용 검사 통과).
  - 주 가지 24e1c87(자료 안 뜸, 자동 닫기 예고): lesson.js 의 setView, viewBox, getExtra({noImg}), ctx.onView, closeAt 경고와 clearInterval, seats.js 의 '자료 안 뜸' 표시, lib/people.js:57 의 noImg 저장이 모두 남아 있다. 판서판(mountBoard)과 학생 막대(mountStudentBar)는 같은 ctx(lesson.js:402)를 받아 view 값이 이어진다.
  - 62d821b(창을 잇달아 열면 내용이 지워짐)는 뒤 커밋(a231bba, a655a2e)이 runbar.js 를 고쳤지만 거꾸로 적용 검사가 통과해 그대로 있다.
- a231bba 는 화면 커밋인데 lib/auth.js, materials.js, plan.js, quiz.js, tasks.js, rules/firestore.class.rules 를 건드렸다. 모두 주석 낱말 바꾸기뿐임을 diff 로 확인했다(동작 변경 0).

### 2. 연결(서버와 화면을 따로)
- 서버: server.js:41~44 의 require 는 모두 글자 그대로다. lib 전체에서 변수로 부르는 require 0건, 서버가 public 의 ES 모듈을 부르는 곳 0건. lib/*.js 와 lib/shared/*.js 를 하나씩 require 해 모두 성공. lib 안 상대 require 대상 11개가 모두 추적 파일이다. `CLASS_FEATURES=tasks,quiz` 로 실제 server.mountApi(실제 auth, 실제 lessonGuard, 가짜 저장소)를 조립하면 라우터 10개가 붙는다(기본 7 + tasks + quiz + quiz-gen). Vercel 묶음에서 빠질 파일은 찾지 못했다.
- 새 서버 경로: GET /lessons/:lid/polls/:pid/tally 의 nos, GET /lessons/:lid/activity(lib/polls.js:298~331)가 public/api.js:234~235 의 pollTally, activity 와 경로와 모양이 맞다. activity 의 판서 수는 lib/strokes.js:126 이 쓰는 장부 칸 이름('<scope>/p<쪽>#<세대>|n<번호>')을 그대로 읽는다.
- 화면: monitor.js 는 lesson.js:318 의 동적 import 로, activity.js 는 lesson.js:309 로 좌석표에 붙어 있다. monitor.js 가 import 하는 drawPage(lesson.js:24), seatStates(seats.js:12), shapePoints, getStroke 는 모두 export 가 있다. 화면 파일들이 부르는 `api.*` 가운데 api.js 에 없는 것은 fetchBlob, pageUrl 둘인데 lesson.js 가 typeof 로 확인한 뒤에만 부르는 옛 호환 길이다. mountMaterialUpload, mountTeacherQuestion 의 인자 모양도 runbar.js 호출과 맞다.
- 좌석표의 `class:answered` 듣기는 destroy 에서 지운다(lesson.js:362). 학생 풀이 보기와 활동 결과 창도 destroy 에서 닫는다.
- 설계 확정 '교실 TV 화면에서는 학생 풀이 보기를 숨김'은 크게 보기(body.big-view)가 .side 를 숨기는 것(ui-teach.css:74)으로 지켜진다.

### 3. 시험
- `SKIP_EMULATOR=1 npm test`: tests 278, pass 277, fail 0, skipped 1(에뮬레이터 규칙 시험), 약 11.6초.
- 새 시험이 고치기 전 코드에서 실패하는지: 3cbbb6e 를 `git archive` 로 임시 폴더에 풀고 지금의 시험 파일만 넣어 돌렸다. polls 2, people 1, plan 1, quiz 10, quiz-gen 4, tasks 1 개가 실패하고, 실패한 시험 이름이 모두 이번 범위에서 고친 것(활동 결과, 자료 안 뜸 표시, 과목 탭, 감사 b554cea8 의 C1~C4, F-1~F-9, 개인정보 가리기, q2 지침)과 맞는다. monitor.test.js 는 새 모듈이라 전에는 파일이 없다. 시험이 실제 결함을 잡는다.
- 가짜 함수가 결함을 가리는지: polls, tasks 시험은 tests/fakes/fake-auth.js 를 쓰지만 새 경로(tally, activity)는 아래 흉내 서버 흐름에서 실제 lib/auth.js 로 다시 돌렸다(dev-fake.js 는 실제 createAuth 를 쓴다). quiz 시험은 실제 lessons.assertLessonWritable 을 넣는다. tests/server.test.js 는 실제 server.mountApi 로 조립한다.
- `node scripts/sim30.js`: 서버 호출 1410번 모두 성공, 429 0.

### 4. 브라우저 흐름(흉내 서버)
- 포트 3345 에는 이미 다른 사람이 띄운 `scripts/dev-fake.js 3345`(PID 31548, 10:09 시작)가 떠 있어 내 서버가 EADDRINUSE 로 못 떴다. 남의 서버는 끄지 않았다. 처음 한 번은 모르고 그 서버에 돌렸고(화면 파일 5개 해시는 작업 폴더와 같았음), 서버 쪽 코드가 같은지 보장할 수 없어 **내가 3355 에 새로 띄운 서버로 다시 돌렸다.** 아래는 3355 결과다.
- `python tests/mvp_e2e.py http://127.0.0.1:3355 <임시 폴더>`: 26단계 모두 OK, 종료 0. 콘솔 오류 2개는 학생 첫 입장 때 /api/join 409(nick_required, 별명 묻기 흐름의 정상 응답)이고 pageerror 는 0. 질문의 '냄' 표시와 활동 결과 표(12-교사-집계, 13-교사-활동결과 사진)를 눈으로 봤다.
- mvp_e2e.py 는 학생 풀이 보기를 다루지 않아 따로 짧은 스크립트로 확인했다(교사 1, 학생 2). 함께 그리기일 때 안내, '각자 그리기 시작'으로 바뀌고 칸 2개, 학생 1이 그린 선이 1번 칸에 그려짐(칠해진 화소 797, aria-label '1번 별빛, 풀이 있음, 크게 보기'), 칸을 눌러 크게 보기, '모두에게 띄우기' 뒤 '띄우기 내리기'로 바뀜, Esc 로 모두 보기, 닫기 뒤 창 사라짐. pageerror 0.
- 내가 띄운 3355 서버(PID 29668)는 끝난 뒤 껐다.

### 5. 문법과 CSS
- public/*.js 문법은 npm test 안 public-syntax 시험(폴더 전체 읽음)으로 통과. 새 파일 monitor.js, activity.js 포함.
- 화면 파일이 쓰는 클래스를 CSS 6개(index.html 이 모두 불러옴)와 대조했다. 정의 없는 것은 act-body, act-opt, entry-fine, more-slot, qf-opt, seats-box, tool-name 이다. more-slot, seats-box 는 자리 표시용(runbar.js:36 이 찾음)이고 나머지는 꾸밈이 없어도 동작에 지장이 없다. entry-fine 은 ui/entry 갈래 때부터 CSS 가 없었다(합치기 손실 아님).

## 결함

중간 이상 0건. 낮음 2건.

### L1 (낮음) 화면 흐름 시험이 페이지 오류에도 통과하고, 새로 붙인 화면 두 가지를 다루지 않는다
- 위치: tests/mvp_e2e.py:23~24, 132
- 장면: pageerror 와 console error 를 모아 끝에 출력만 하고 종료 코드는 0 이다. 화면 모듈이 예외를 던져도 앞 단계 expect 가 우연히 통과하면 '통과'로 보인다. 또 a231bba 가 '학생 풀이 보기 연결, 새 화면에 맞춘 흐름 점검'이라 했지만 mvp_e2e.py 에는 학생 풀이 보기와 '자료 안 뜸' 단계가 없다(이번에는 감사관 스크립트로 따로 확인해 동작함).
- 재현: `grep -n "학생 풀이 보기\|자료 안 뜸\|sys.exit" tests/mvp_e2e.py` 결과 없음.
- 고칠 방법: pageerror(그리고 409 nick_required 같은 알려진 응답을 뺀 console error)가 있으면 `sys.exit(1)`. 학생 풀이 보기(각자 그리기 시작, 칸 그림, 띄우기)와 자료 못 받음(쪽 그림 요청을 막아 좌석 '자료 안 뜸') 단계 추가.
- 담당과 시점: 주 실행자, 다음 화면 작업 때.

### L2 (낮음) 활동 결과의 판서 수가 번호 기준이라 번호를 넘기면 옛 주인 선 수가 새 주인에게 붙는다
- 위치: lib/polls.js:323~327(장부 칸 끝 `|n<번호>` 로 합침), lib/strokes.js:126(`'n' + req.student.no`)
- 장면: 수업 중 3번을 번호 넘기기(reassign)로 다른 학생에게 주면, 활동 결과 표의 3번 '그린 양'에 옛 주인이 그린 선 수가 더해진다. 답은 sid 로 걸러 새 주인에게 붙지 않는데(시험 polls.test.js:440 제목도 그렇게 약속), 판서 수는 같은 보장을 하지 않는다. 시험은 답만 확인하고 판서 수의 번호 넘기기 경우는 넣지 않았다.
- 재현: 코드 근거. 판서 장부 칸은 함께 쪽이 'shared/p1#0|n3' 처럼 sid 가 없어 넘기기 전후를 가를 수 없다. polls.test.js:449 의 장부에 옛 주인 선('shared/p1#0|n4')을 넣으면 a.strokes 에 4번이 생긴다(4번 답은 걸러지는 것과 다름).
- 영향: 선생님 화면에서만 보이는 숫자이고 내용(그림)은 드러나지 않는다. 수업 중단이나 자료 손실은 없다.
- 고칠 방법: 장부 사람 표시를 'n<번호>' 대신 sid 로 쓰고 activity 에서 지금 좌석 sid 로 번호를 찾거나, 표에 '번호를 넘긴 뒤 수는 합쳐질 수 있음'을 적는다. 시험에 넘기기 경우 추가.
- 담당과 시점: 질문과 활동 결과 담당(주 실행자), 다음 서버 작업 때.

## 참고(결함 아님)
- scripts/sim30.js 출력의 'Firestore 호출 4230번(요청당 2)'은 1410 × 3 = 4230 이라 설명 글과 숫자가 맞지 않는다. 비용 감사(F) 확인 거리.
- 포트 3345 를 쓰는 남의 흉내 서버(PID 31548)가 아직 떠 있다. 누가 띄웠는지 실행자가 확인해 주기 바란다.

## 미검증
없음. 다만 Firestore 보안 규칙 아래의 실시간 구독(흉내 서버는 규칙을 걸지 않음)과 실제 Vercel 묶음 배포는 이 역할 범위 밖이라 보지 않았다.
