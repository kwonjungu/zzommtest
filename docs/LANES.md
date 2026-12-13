# 병렬 갈래 분담표 — 창 여러 개가 동시에 고리를 돌릴 때(2026-12-13)

규칙: **자기 갈래 파일만 고친다.** 남의 파일을 고쳐야 하면 docs/LOOP-QUESTIONS.md 에 "갈래 X가 Y 파일 필요"라고 적고 넘어간다.
가지: `lane/<글자>` 에서 일하고, 항목 하나 끝날 때마다 `git pull --rebase origin feat/phase1` → loop-check 통과 → `git push origin lane/<글자>`. **feat/phase1 에는 합치기 갈래(Z)만 합친다.**
공통 파일(docs/LOOP-BACKLOG.md)은 자기 갈래 줄의 상태 칸만 바꾼다. tests/mvp_e2e.py 는 Z 만 고친다(다른 갈래는 새 시험 파일을 만든다).
흉내 서버 포트: A 3401, B 3402, C 3403, D 3404, E 3405, Z 3409.

| 갈래 | 맡은 일(순서대로) | 고쳐도 되는 파일 |
|---|---|---|
| A 학생 화면 | ① app-eval 의 학생 화면(kid) 작은 누름 칸, 작은 글씨 0으로 ② L05 질문 뜨면 초점 이동, 판서 색 단추 이름 ③ L06 학생 대기 안내 ④ 학생 화면 끊김과 다시 들어오기 다듬기 | public/student.js, public/question.js, public/polls.js, public/ui-board.css, public/ui-question.css, public/ui-entry.css, tests/polls.test.js(화면 부분), tests/student-*.test.js |
| B 선생님 수업 화면 | ① app-eval 의 선생님 화면 작은 누름 칸, 주 단추 둘 이상 0으로 ② L07 빠른 질문 더하기 ③ L08 같은 질문 한 번 더 ④ L10 최근 질문 다시 쓰기 | public/runbar.js, public/teacher-question.js, public/lesson.js, public/seats.js, public/ui-teach.css, lib/polls.js, lib/plan.js, tests/plan.test.js, tests/teacher-*.test.js |
| C 서버 튼튼함 | ① L17 화면 CSP 머리 ② L12 지난 수업 문서 사본 실패 정리 ③ L13 실패한 업로드 쪽 할당 돌려주기 ④ L11 풀이 보기 재구독 간격 ⑤ L15 같은 학교망 30명 입장 시험 | server.js, vercel.json, lib/materials.js, lib/rooms.js, lib/purge.js, public/monitor.js, scripts/sim30.js, tests/materials.test.js, tests/rooms.test.js, tests/monitor.test.js, tests/server.test.js |
| D 수업 앞뒤 | ① L09 수업 끝 결과 한 장과 지난 수업 돌아보기 ② L14 여러 학생 코드 한꺼번에 새로 뽑아 인쇄 ③ 준비함 화면 다듬기 ④ L16 사용 방법 쪽 새 화면으로(사진 다시 찍기) | public/teacher.js, public/activity.js, public/ui-entry.css 는 A 와 겹치니 쓰지 말고 public/ui-prep.css, lib/lessons.js, lib/prep.js, public/help/*, tests/lessons.test.js, tests/prep*.test.js |
| E 퀴즈와 게임 | ① app-eval 을 CLASS_FEATURES=quiz 로 돌려 퀴즈와 게임 화면 문제 0으로 ② L18 게임 세 번째 종류(그림 생성 포함, docs/LOOP.md 4장) ③ 퀴즈 홈과 결과표 다듬기 | lib/quiz.js, lib/quiz-gen.js, lib/game*.js, public/quiz-*.js, public/game-*.js, public/ui-quiz.css, public/ui-game.css, public/assets/game/*, tests/quiz*.test.js, tests/game.test.js |
| Z 합치기 | 30분마다(또는 갈래 셋이 푸시하면) lane/A~E 를 차례로 feat/phase1 에 합친다. 합칠 때마다 loop-check 와 app-eval(래칫). 실패한 갈래는 합치지 않고 그 갈래 질문 목록에 까닭을 적는다. 다섯 번 합칠 때마다 docs/LOOP.md 2장 감사 | tests/mvp_e2e.py, docs/loop/metrics-baseline.json, docs/LOOP-BACKLOG.md, docs/HANDOFF-D2.md |

갈래 일이 다 끝나면: 그 갈래 파일 범위 안에서 docs/APP-LOOP.md ①정찰을 돌려 스스로 일을 찾는다(범위 밖 일은 질문 목록).
