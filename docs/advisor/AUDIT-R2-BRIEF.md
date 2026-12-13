# 감사 2회차 공통 지시 (2026-12-13)

후보 7446e64a0317584a, 기준 커밋 686afe3(가지 feat/phase1). 1회차(8dbe9b45) 뒤 바뀐 것: 1회차 결함 고침(질문 내는 중 만료, 손들기 가림, 번호 넘긴 뒤 판서 주인과 선 수, 활동 결과 가림과 8초 주기, 집계 상한, 쪽 그림 다시 쓰기, 대비와 단추 크기, 토큰 깨우기 갱신과 연결 끊김 띠), 퀴즈 화면과 코스웨어(public/quiz-*.js) 합침, 퀴즈 서버 보강(lib/quiz.js tally, count, level, stats), 수업에 퀴즈 띄우기(lib/lessons.js 의 quiz 상태, student.js 의 퀴즈 덮개), 퀴즈 게임(lib/game.js, public/game-*.js, CLASS_FEATURES=quiz 일 때만 켜짐).
- 기능을 켠 상태로도 본다: CLASS_FEATURES=quiz node scripts/dev-fake.js <포트>. 게임 30명 흉내는 node scripts/dev-game.js, 가상 학생은 scripts/virtual-students.js(JEV 사용, 없으면 고정 확률).
- 앞 회차 보고서(AUD-8dbe9b45-*)는 네 독자 검토를 마친 뒤에만 대조한다. 그 결함이 정말 고쳐졌는지 재현으로 확인한다.
- 저장소는 고치지 말고 보고서만 docs/advisor/rounds/AUD-7446e64a-r1-<역할 글자>.md(첫 줄 판정: PASS, FAIL, 미검증). 포트는 역할마다 3371~3376(A~F). 자기가 띄운 서버만 끈다. 운영 저장소, 실제 Firebase, Redis, 외부 AI 를 부르지 않는다.
