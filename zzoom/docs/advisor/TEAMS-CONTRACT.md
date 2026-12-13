# 세 팀 병렬 작업 계약 (T01 실행)

기준: docs/advisor/rounds/T01-advisor.md(판정 D-T01-1~4), docs/DESIGN.md(5차 + 7-6 확정본), docs/advisor/PHASE1-CONTRACT.md(모듈 모양, 데이터, auth 모양). 브랜치 feat/phase1. **자기 줄 파일만 만든다.** 커밋, 푸시, 배포, 규칙 게시 금지. 공통 파일(server.js, public/api.js, lib/shared/*, rules/*, package.json)은 통합 담당(실행자)만 고친다. 연결이 필요하면 보고서에 "붙이는 법"을 적는다.

공통: `node --test tests/*.test.js` 가 깨지지 않게. 화면 원칙 docs/DESIGN.md 11-1(Action Blue #0066cc 하나, Pretendard, 굵기 400/600, 학생 글씨 20px 이상과 조작 영역 56px 이상, 그림자와 장식 그러데이션 금지, 색에만 기대지 않는 상태). 서버 질의는 색인 없이(tests/indexes.test.js). 학생 개인정보 저장 금지, 외부 AI 에 학생 자료 금지. 보고서 docs/advisor/rounds/T1-<줄>.md, 문체는 가운뎃점과 화살표 나열 금지.

| 팀 | 줄 | 파일(이것만) | 할 일 |
|---|---|---|---|
| 디자인 | A 화면 구조(디자인 총괄) | public/teacher.js, public/student.js, public/app.js | 교사 동선(동의, 로그인, 반 목록, 수업 열기 한 번), 학생 동선(코드 하나로 입장) 정리, 불필요한 선택 없애기. 디자인 결정은 A 가 한다(D-T01-1) |
| 디자인 | B 시각 언어 | public/style.css, public/index.html | 토큰을 style.css CSS 변수로 모으기(D-T01-2), 반응형(1366×768, 1024×768, 768×1024), 11-1 위반 없애기. seats.js 와 lesson.js 의 직접 지정 크기를 옮길 클래스는 만들어 두고, 그 파일 수정은 C 와 F 가 한다 |
| 디자인 | C 접근성 | public/ui.js, public/consent.js, public/seats.js | 입력 오류, 초점 이동, 키보드 조작, 좌석 상태를 색 없이도 알기, 쉬운 안내 글. seats.js 안 별도 CSS 를 B 의 클래스로 바꾸기 |
| 디자인 | E 독립 화면 검수 | docs/advisor/rounds/T1-E.md, 캡처는 docs/advisor/shots/ | 운영 https://zzoom-class.vercel.app 를 세 크기로 캡처(구글 로그인 앞 화면과 학생 입장 화면까지, 실제 학생 정보와 코드는 남기지 않음), 문제와 재현 조건 기록. 구현하지 않는다 |
| 기능 | F 판서 안정화 | public/lesson.js, public/draw.js, tests/board.test.js | D-T01-3: 획을 그린 순간의 공개 범위(shared 또는 mine), 쪽, 세대를 전송 끝까지 고정(대기열 항목마다 기록). 전송 지연, 재접속, 모드 전환 중 각자 획이 함께로 가는 것 0건을 시험으로. lesson.js 안 직접 지정 크기를 B 의 클래스로 |
| 기능 | I 과제 | lib/tasks.js, public/tasks.js, tests/tasks.test.js | 설계 7-3: 글과 그림 제출(그림은 그 쪽 판서 사본), 댓글, 칭찬 도장, 다시 내기 허용과 막기, 마감. 경로 class_rooms/{rid}/tasks/{tid}/subs/{sid}. 사진 제출 보류 |
| 기능 | J 질문과 투표 | lib/polls.js, public/polls.js, tests/polls.test.js | 설계 7-2: 선택형(보기 6개까지), OX, 짧은 답(30자), 원표는 class: Redis 에만, 중복 제출 막기, 교사가 공개하기 전 결과 숨김 |
| 퀴즈 | Q1 자료와 문항 | public/quiz-extract.js, lib/quiz-gen.js, tests/quiz-gen.test.js | 7-6 1, 2항: 교사 브라우저 글 뽑기(PDF pdf.js, HWPX/PPTX XML, HWP 는 rhwp — 쭘 vendor 가 없으면 자리만), 20자 미만 표시, 글 없는 쪽만 OCR 후보. 서버 Solar 호출(solar-pro-4 판 고정, json_schema strict, 10문항, 근거 문장 대조, 재시도 2번, 캐시 키, UPSTAGE_API_KEY 없으면 503 no_ai). 시험은 가짜 fetch 로 |
| 퀴즈 | Q2 퀴즈 서버 | lib/quiz.js, tests/quiz.test.js | 7-6 3, 4항: 퀴즈 원본(교사만), 배포 회차 고정(정답은 Redis class:quiz:{rid}:{qid}:{runId}:key), 각자 풀기(마감 전 정오만, 마감 뒤 정답과 해설), 실시간(서버가 시작과 마감, Lua 로 첫 답과 요청 식별자, 마감 전 접수만), 퇴장과 닫힌 수업 거절. Redis 명령을 줄이는 쪽으로(원표 Lua 하나). 시험표 Q01-laneD, Q02-laneB 를 시험으로 |
| 퀴즈 | Q3 미니 게임 | public/games/astray/(내려받은 원본과 LICENSE), public/quiz-game.js | 사용자 선택: 3D 미로 Astray(퍼블릭 도메인). 원본 저장소에서 받되 외부 통신과 분석 태그를 떼고, 화면 방향 단추(터치, 56px)를 더하고, 격리 iframe(sandbox) + postMessage(출처 검사)로 "맞힘이면 앞으로 한 칸, 멈춤, 계속" 신호만 받게. 문제와 정답은 게임에 주지 않는다 |

차례: B 의 클래스가 나오기 전에는 C 와 F 가 임시 클래스 이름을 쓰고 보고서에 적는다. 통합 담당이 끝에 맞춘다. 판서 사용성(D)은 F 가 끝난 뒤 따로 돈다.
