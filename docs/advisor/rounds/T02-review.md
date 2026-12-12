# T02 독립 검토 — 세 팀 작업물과 멈춘 디자인 마무리 갈래

검토일 2026-12-12. 기준 커밋 988458e(feat/phase1) 위의 커밋하지 않은 작업 폴더. 저장소는 고치지 않았고 이 파일 하나만 썼다.
확인 방법: `git diff 988458e`, 새 파일 목록, 갈래 보고서 10개와 계약서 대조, public/*.js 전부 ES 모듈 문법 검사(`node --experimental-default-type=module --check`), JS 에서 쓰는 클래스 이름과 style.css 정의 대조(스크립트), server.js 의 mountApi 를 가짜 auth 로 조립해 경로 목록 뽑기, 시험과 sim30 실행.

## 1. 손실 없음 확인

갈래끼리 덮어써서 사라진 작업은 **한 곳(C 의 좌석 끊김 모양)** 말고는 없다. 갈래별로 보고서에 적은 변경이 작업 폴더에 그대로 있다.

| 갈래 | 확인한 것 | 결과 |
|---|---|---|
| A 화면 구조 | teacher.js 의 첫 반 주인공 화면, 접힌 새 반 만들기(aria-expanded, 펼치면 초점), 카드의 '수업 열기' 하나와 live-tag, Enter 이동, '마지막 단계예요', 학생 코드 관리 안내 줄과 단추별 aria-label, 내보내기 btn-warn, seats-table, narrow, row-between, input-short. app.js 의 btn-kid, 빈 popstate 지움 | 모두 있음 |
| B 시각 언어 | style.css 변수(색, 글꼴, 모서리, 간격, 누르는 곳, 틀), 반응형 1100, 900, 800, 640, 높이 800, 100dvh, 움직임 줄이기, 인쇄. 새 클래스 표 전부. index.html 의 skip 링크, main tabindex, theme-color, description. 굵기 500과 700, 그림자, 그러데이션 없음, 괄호 짝 맞음 | 모두 있음 |
| C 접근성 | ui.js 의 show 초점 이동과 focus:false, focusView, toast 길이별 시간과 Esc, 누르면 닫기, error 면 role alert, fieldError, clearFieldError, errText 의 429 초 안내. consent.js 의 aria-disabled 와 까닭 안내, aria-describedby, aria-live, 숨은 caption. seats.js 의 role group 과 칸 수 이름, 끊김과 나감 글(seat-state) | 있음. 단 좌석 끊김 모양은 아래 3장 |
| E 화면 검수 | docs/advisor/shots 의 캡처 15장과 잰 값 json 2개 | 모두 있음 |
| F 판서 범위 | draw.js 의 takeBatch, createSendQueue export, 항목마다 scope, getScope, makeSender meta.scope. lesson.js 의 send(list, meta) 와 getScope. tests/board.test.js 5개 | 모두 있음 |
| I 과제 | lib/tasks.js 경로 5개, public/tasks.js, tests/tasks.test.js 8개 | 모두 있음 |
| J 투표 | lib/polls.js 경로 6개, public/polls.js, tests/polls.test.js 9개 | 모두 있음 |
| Q1 문항 만들기 | lib/quiz-gen.js(POST /rooms/:rid/quiz/generate), public/quiz-extract.js, tests/quiz-gen.test.js 11개 | 모두 있음 |
| Q2 퀴즈 서버 | lib/quiz.js 경로 8개, tests/quiz.test.js 17개 | 모두 있음 |
| Q3 미니 게임 | public/games/astray 의 index.html, game.js, Three.js, Box2dWeb.min.js, maze.js, textures.js, LICENSE, THIRD_PARTY.txt, public/quiz-game.js, 캡처 qg-2-after.png | 모두 있음 |
| 통합 담당 | server.js 라우터 목록 4개 추가, api.js 의 teacherPatch, teacherGet, teacherCall, studentCall, quizGenerate | 있음. 단 studentCall 이 두 번 선언돼 깨짐(6장) |

## 2. 보고서와 다른 것

| 보고서 | 적힌 것 | 실제 |
|---|---|---|
| T1-C | "끊김은 투명도(0.55) 대신 굵은 점선과 옅은 바탕" | 지금 style.css 262행 `.seat--stale { opacity: .55; border-style: dashed; }`. C 가 고친 값은 SEATS_CSS 안에 있었는데 디자인 마무리 갈래가 SEATS_CSS 를 비우면서 B 의 옛 값만 남았다. 투명도 때문에 글자 대비가 떨어지는 문제가 되살아났다 |
| T1-C | "SEATS_CSS 의 값을 style.css 토큰으로 바꿈" | 계획대로 SEATS_CSS 는 빈 값이 됐다(seats.js 62행). 의도된 변경이지만 위 끊김 모양 손실의 원인 |
| T1-A | "student.js 는 고치지 않음" | 디자인 마무리 갈래가 그 뒤 고쳤다(정상, 지시 범위 안) |
| T1-F | "lesson.js 인라인 13곳은 하지 않음" | 디자인 마무리 갈래가 했다(5장) |
| T1-B | 학생 코드 관리 표 단추 칸은 `td.actions` | teacher.js 는 `td class="row"` 를 쓴다. 800px 아래 `table.seats-table td { display:block }` 이 `.row` 의 flex 를 이겨 단추가 줄 글자처럼 흐른다. 깨지지는 않지만 B 가 만든 `td.actions` 줄바꿈 규칙이 안 걸린다 |
| T1-I, T1-J, T1-Q1, Q2, Q3 | "붙이는 법" 의 화면 연결 | 서버와 api.js 는 붙었지만 teacher.js, student.js, lesson.js 어디에서도 tasks.js, polls.js, quiz-extract.js, quiz-game.js 를 불러오지 않는다. 화면에서는 아직 쓸 수 없다(예정된 미완료) |
| T1-Q1 | vercel.json 에 quiz/generate maxDuration 60 권고 | vercel.json 에 없음 |

## 3. 겹쳐 고친 파일

| 파일 | 고친 갈래 | 판정 |
|---|---|---|
| public/seats.js | C, 디자인 마무리 | C 의 마크업 변경(role group, seat-state)은 살아 있다. C 가 SEATS_CSS 에 넣은 끊김 모양(점선 굵게, 옅은 바탕, 투명도 없음)은 비우면서 사라졌다. style.css 로 옮겨야 한다. 초점 테두리와 움직임 줄이기는 style.css 의 button:focus-visible 과 prefers-reduced-motion 이 덮어 주므로 잃은 것 없음 |
| public/lesson.js | F, 디자인 마무리 | 충돌 없음. F 의 send(list, meta) 와 getScope 가 그대로 있고, 그 위에 클래스 바꾸기와 wrong_mode 안내가 얹혔다 |
| public/teacher.js | A, 디자인 마무리 | 충돌 없음. A 의 동선 위에 fieldError 가 얹혔다(75, 146 ~ 148행) |
| public/student.js | 디자인 마무리만 | 해당 없음 |
| public/style.css | B 만 고침. A, C, F, tasks.js, polls.js 가 클래스를 씀 | A, C, F 가 쓰는 클래스는 모두 정의됨. tasks.js 와 polls.js 클래스는 대부분 없음(4장) |
| public/api.js, server.js | 통합 담당만 | api.js 중복 선언(6장) |
| tests/people.test.js | 디자인 마무리만 | 166 ~ 170행을 style.css 읽기로 바꿈, 통과 |

## 4. 없는 CSS 클래스

public/*.js 에서 class 속성, classList, 문자열 마크업의 class 로 쓰는 이름을 모두 뽑아 style.css 와 견줬다. `seat--${conn}` 은 stale, left, never, alert 가 정의돼 있고 online 은 꾸밈이 필요 없어 문제없다.

| 파일 | style.css 에 없는 클래스 |
|---|---|
| public/polls.js | poll-list, poll-item, poll-actions, poll-live, poll-new, poll-optbox, poll-kind, poll-q, poll-note, poll-short, poll-input, poll-send, poll-choices, poll-choice, poll-err, poll-ans, poll-anslist, poll-result, poll-total, poll-bar, poll-opt, poll-track, poll-fill (23개, 전부 없음. polls.js 안에 따로 넣는 CSS 도 없다) |
| public/tasks.js | tasks, task-list, task, task-head, task-body, task-new, task-text, task-state, task-subs, task-sub, task-sub-head, task-feedback, primary, big, open (15개) |

영향: 과제의 '과제 내기'(`btn primary`)는 파란 주 단추가 아니라 기본 단추로 보이고, 학생 '내기'(`btn primary big`)는 56px 와 20px 를 받지 못한다. 투표는 보기 단추와 막대 그래프 모양이 전혀 없다(poll-fill 의 width 만 style 로 들어가 막대 바탕이 안 보인다). A, C, F 와 lesson.js, teacher.js, seats.js, consent.js, app.js 가 쓰는 클래스는 모두 있다.

## 5. 디자인 마무리 갈래 진행 상황

| 할 일 | 상태 | 근거 |
|---|---|---|
| 학생 코드 칸 aria-invalid 와 fieldError | 완료 | student.js 26행 `inp.id = 'code-input'`, 37행 틀린 글자일 때 fieldError(aria-invalid 와 칸 아래 field-error), 40행 고치면 clearFieldError, 28행 빈칸 안내 "8자리를 넣으면 들어가기 단추가 켜져요"(E4) |
| 같은 칸의 "틀린 글자를 모두 알려 주기"(T1-B 의 E3 요청) | 일부 | student.js 31행 `find` 로 첫 틀린 글자 하나만 알린다 |
| toast 대신 fieldError | 완료 | student.js 78행 별명, teacher.js 75행 화면 이름, 146 ~ 148행 반 이름과 학생 수. student.js 는 toast 를 더 쓰지 않아 import 에서도 뺐다 |
| consent.js measure | 완료 | consent.js 40행 `class: 'section stack measure'`, 인라인 max-width 지움 |
| seats.js SEATS_CSS 비우기와 people 시험 | 완료(손실 하나) | seats.js 62행 `SEATS_CSS = ''`, lesson.js 157행 주입 지움, people.test.js 166 ~ 170행. C 의 끊김 모양이 사라짐(2, 3장) |
| lesson.js 인라인 13곳을 클래스로 | 완료 | 33 ~ 36행 board-canvas, board-wrap, board-tools, board-col. 67 ~ 68행 tool 과 tool-swatch(팔레트 색만 style), 79 ~ 86행 도형, 모눈, 채우기, 쪽 지우기 tool. 99행 tool-sep. 159행 seats-summary mb-2. 216행 hand-btn. 268, 273행 spacer. 남은 style 은 팔레트 색 하나뿐(허용) |
| 늦은 각자 획 409 wrong_mode 안내 | 완료 | lesson.js 45행 lastModeNote, 56 ~ 61행 5초에 한 번 "선생님이 그리기 방식을 바꿨어요. 다시 그려 주세요." isRetry 가 409 를 다시 보내기로 치지 않아(24행) 되풀이 없음 |
| 반쯤 고친 흔적 | 없음 | 다섯 파일 모두 문법 검사 통과, 끊긴 문장이나 짝 안 맞는 괄호 없음 |

정리: 여섯 할 일 중 다섯은 끝났고, 학생 코드의 "틀린 글자 모두 알리기"만 일부다. 멈춘 갈래가 남긴 위험한 흔적은 없다. 다만 SEATS_CSS 를 비울 때 C 의 값을 style.css 로 옮기지 않은 손실이 하나 있다.

## 6. 깨진 코드

1. **public/api.js 의 studentCall 두 번 선언(치명)**. 208행(통합 담당이 새로 넣음)과 263행(원래 있던 것)이 같은 이름이다. 문법 검사 결과 `SyntaxError: Identifier 'studentCall' has already been declared`. api.js 를 불러오는 app.js, student.js, teacher.js, tasks.js 가 모두 못 뜨므로 **첫 화면부터 아무것도 안 나온다**. 시험은 api.js 를 불러오지 않아 140개가 통과해도 이걸 잡지 못한다. 고치는 법: 263행을 지우고 208행(GET 이면 몸 없음, 그 밖에는 빈 객체)을 남긴다. 원래 263행은 body 가 없으면 undefined 를 보냈는데 208행은 POST 에 `{}` 를 보낸다. 기존 호출(lesson.js 의 strokes, hand 등)은 모두 몸을 넘기므로 동작 차이는 없다.
2. 그 밖의 public/*.js 와 games/astray/game.js 는 문법 검사 통과.
3. 불러오기와 내보내기 대조: fieldError, clearFieldError, focusView 는 ui.js 에서 내보내고 teacher.js, student.js 가 쓴다. createSendQueue, takeBatch 는 draw.js 에서 내보내고 시험이 쓴다. teacherPatch 는 api.js 에 있고 tasks.js 73, 74행이 쓴다. tasks.js 가 쓰는 watchQuery, watchDoc, studentCall, isKicked, teacherPost 도 모두 있다. tasks.js 의 errText 는 파일 안 21행에 따로 있다. 빠진 내보내기 없음.
4. 서버 쪽 빠진 것은 없다(7장).

## 7. 서버 연결

server.js 의 mountApi 를 가짜 auth 로 조립해 경로를 뽑았다. 새 라우터 넷이 모두 붙고 deps.lessonGuard 는 81행 mountApi 전에(80행) 들어간다.

| 라우터 | 붙은 경로 | api.js 로 부르는 법 |
|---|---|---|
| lib/tasks | POST /rooms/:rid/tasks, PATCH /rooms/:rid/tasks/:tid, POST .../subs/:sid/feedback, POST .../subs/:sid/redo, POST .../submit | teacherPost, teacherPatch, studentCall('POST') |
| lib/polls | POST /lessons/:lid/polls, POST .../answer, GET .../mine, GET .../tally, POST .../close, POST .../reveal | teacherPost, teacherGet, studentCall('GET' 또는 'POST') |
| lib/quiz | POST /rooms/:rid/quizzes, PUT /rooms/:rid/quizzes/:qid, POST .../runs, .../next, .../reveal, .../void, .../sync, .../answer | teacherPost, teacherCall('PUT'), studentCall('POST') |
| lib/quiz-gen | POST /rooms/:rid/quiz/generate | quizGenerate(rid, text, grade, kinds) |

경로와 api.js 도우미의 모양이 맞는다. 퀴즈 원본 PUT 은 전용 도우미가 없어 teacherCall 로 불러야 한다. lib/purge.js 는 이미 LESSON_SUBS 에 polls 와 quiz, ROOM_TREE 에 tasks.subs 와 quizzes.runs.students 를 지운다. 규칙 파일에도 quizzes 블록이 있다. Redis 의 class:poll 키는 즉시 지우지 않고 31일 수명에 맡긴다.

## 8. 시험 결과

- `node --test tests/*.test.js`: 140개, 통과 140, 실패 0.
- `node scripts/sim30.js`: 학생 30명 40분, 서버 호출 1410번 모두 성공, 429 0번, Firestore 4230번, Redis 1410번.
- 주의: 두 검사 모두 api.js 를 불러오지 않아 6장 1번의 치명 오류를 잡지 못했다. public/*.js 를 모듈로 문법 검사하는 시험을 하나 더하길 권한다.

## 9. 다시 시작할 때 할 일 목록(파일별)

| 파일 | 할 일 | 급함 |
|---|---|---|
| public/api.js | 263행 `export const studentCall = ...` 지우기(208행 남김) | 가장 먼저 |
| tests/(새 시험 하나) | public 아래 모든 .js 를 ES 모듈로 문법 검사(`node --check` 를 자식 프로세스로)하는 시험. 같은 이름 두 번 선언 같은 사고를 막는다 | 높음 |
| public/style.css | `.seat--stale` 을 C 의 뜻대로 투명도 없이 굵은 점선과 옅은 바탕으로(예: `opacity:1; border:2px dashed var(--ink-48); background: var(--parch)`) | 높음 |
| public/style.css | poll-* 23개, task-* 와 tasks, primary, big, open 클래스 정의. 학생 쪽 단추 56px 와 20px, 막대 바탕(poll-track), 상태 글(task-state) 색에만 기대지 않게. 또는 tasks.js 의 `btn primary`, `big` 을 기존 `btn-primary`, `btn-kid` 로 바꾸는 쪽을 디자인 총괄 A 가 정한다 | 높음(화면 연결 전) |
| public/teacher.js | 학생 코드 관리 표 단추 칸 `td class="row"` 를 `row actions` 로(B 의 800px 줄바꿈 규칙 적용). `querySelectorAll('button')[2]` 대신 act 의 cls 인자로 'btn-plain btn-warn' 넘기기(순서가 바뀌면 엉뚱한 단추가 경고 모양이 됨) | 보통 |
| public/teacher.js, student.js, lesson.js | 과제(mountTeacherTasks, mountStudentTasks), 투표(mountTeacherPolls, mountStudentPoll), 퀴즈(문항 만들기 화면, 회차, quiz-game 연결) 화면 붙이기. 한 파일은 한 갈래만 고치게 나눈다 | 다음 단계 |
| public/student.js | 코드 칸에서 틀린 글자를 모두 모아 한 번에 알리기(31행 find 를 filter 로, 겹친 글자 빼기) | 낮음 |
| public/student.js, teacher.js | 입력 칸에 바로 초점을 주는 화면(코드, 별명, 화면 이름)은 `show(node, { focus: false })` 로 제목 초점과 입력 초점이 두 번 읽히지 않게 | 낮음 |
| vercel.json | quiz/generate 경로 maxDuration 60(Q1 권고, 실측 전) | Solar 열쇠 생긴 뒤 |
| lib/purge.js | 원하면 class:poll:<lid>:* 와 class:pollcount:<lid> 즉시 지우기 | 낮음 |
| docs/advisor/rounds/T1-DI.md | 디자인 마무리 갈래 보고서가 없다. 이 검토 5장을 그 기록으로 쓰거나 짧게 남긴다 | 낮음 |
