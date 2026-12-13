# 고리 백로그 — 위에서부터. 상태: 대기 / 진행 / 끝 / 막힘
근거: docs/advisor/rounds/D3-advisor.md 4장(W번호), CLOSE-7446e64a-*.md, AUD-7446e64a-r1-*.md, docs/HANDOFF-D2.md 마지막 상태

| 번호 | 상태 | 할 일 | 파일 | 근거 |
|---|---|---|---|---|
| L01 | 끝 | 감사 2회차 고친 항목 확인 시험 보강(게임 덮개 끝남, 퀴즈 메뉴 숨김, 땅따먹기 별명 없음, 정답 가림) — 화면 흐름 시험에 단계 추가. 화면 흐름 30단계 통과 | tests/mvp_e2e.py, scripts/dev-fake.js | HANDOFF-D2 마지막 상태 |
| L02 | 막힘 | 준비함 화면 연결은 의존하는 서버 작업과 화면 꾸밈 파일 범위를 확인한 뒤 다시 진행 | public/runbar.js, public/teacher.js, public/ui-prep.css, public/api.js | BACKLOG-D2 U-D3-2 |
| L03 | 끝 | W01 손들기, '다 했어요', '도와주세요'를 교사 좌석표에 표시하고 쪽 변경 때 자동 해제. 브라우저와 전체 관문 통과 | lib/people.js, public/lesson.js, public/seats.js | D3 W01 |
| L04 | 대기 | W02 일반 질문에 '잘 모르겠어요' 답(교사만 확인) | lib/polls.js, public/polls.js, public/teacher-question.js | D3 W02 |
| L05 | 대기 | W07 질문이 뜨면 키보드 초점 이동, 판서 색 단추에 색 이름 | public/question.js, public/lesson.js | D3 W07 |
| L06 | 대기 | W08 학생 대기 안내(처음 40초 자동 입장 안내) | public/student.js | D3 W08 |
| L07 | 대기 | W05 빠른 질문에 '오늘 얼마나 알았나요', '알게 된 것 한 줄' | public/teacher-question.js | D3 W05 |
| L08 | 대기 | W04 같은 질문 한 번 더 묻기 | public/teacher-question.js, lib/polls.js, lib/plan.js | D3 W04 |
| L09 | 대기 | W06 수업 끝 결과 한 장과 지난 수업 돌아보기(30일, 읽기 전용) | public/teacher.js, public/activity.js, lib/lessons.js | D3 W06 |
| L10 | 대기 | W14 최근 질문 다시 쓰기 | lib/polls.js, public/teacher-question.js | D3 W14 |
| L11 | 대기 | W10 풀이 보기 재구독 간격 늘리기 | public/monitor.js, tests/monitor.test.js | D3 W10 |
| L12 | 대기 | W11 지난 수업 문서 사본 실패 때 복사 멈춤과 정리 | lib/materials.js, tests/materials.test.js | D3 W11 |
| L13 | 대기 | W12 실패한 업로드 쪽 할당 돌려주기, 남은 쪽 수 표시 | lib/materials.js, lib/plan.js, public/runbar.js | D3 W12 |
| L14 | 대기 | W17 여러 학생 코드 한꺼번에 새로 뽑아 인쇄 | public/teacher.js, lib/rooms.js | D3 W17 |
| L15 | 대기 | W18 같은 학교망 30명 동시 입장과 틀린 코드 시험 | tests/rooms.test.js, scripts/sim30.js | D3 W18 |
| L16 | 대기 | 사용 방법 쪽(public/help)을 새 화면으로 다시 찍고 글 고치기 | public/help/* | HANDOFF-D2 주의 |
| L17 | 대기 | 화면 CSP 머리 추가(운영 배포 전 조건, 기존 외부 주소 목록 그대로 허용) | server.js, vercel.json | AUD-8dbe9b45 A L3 |
| L18 | 대기 | 게임 세 번째 종류(이미지 생성 환경에서 그림 포함, 개인전과 팀전, 4장 그림 규칙) | lib/game-*.js, public/game-*.js, public/assets/game | 사용자 12-13 "여러 종류" |
| L19 | 대기 | 완료와 도움 신호를 학생 도움말과 설계 문서에 반영 | public/help/student.html, docs/DESIGN.md | L03 W01 |
