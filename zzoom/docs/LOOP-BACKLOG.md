# 고리 백로그 — 위에서부터. 상태: 대기 / 진행 / 끝 / 막힘
근거: docs/advisor/rounds/D3-advisor.md 4장(W번호), CLOSE-7446e64a-*.md, AUD-7446e64a-r1-*.md, docs/HANDOFF-D2.md 마지막 상태

| 번호 | 상태 | 할 일 | 파일 | 근거 |
|---|---|---|---|---|
| AUD01 | 끝 | 수업 종료 요약은 학생별 답 대신 서버 집계 숫자만 반환하도록 분리. 교사 전용·학생 거부·답 없는 응답 시험 통과 | lib/polls.js, public/api.js, public/teacher.js, tests/polls.test.js, tests/mvp_e2e.py | 여섯 눈 개인정보 감사 |
| AUD02 | 끝 | 지난 수업 조회에서 200건 고정 상한을 없애고 반별 단일 같음 질의와 필요한 필드만 읽어 최신 10개 보장 | lib/lessons.js, tests/lessons.test.js | 여섯 눈 저장소 감사 |
| AUD03 | 끝 | L08 단발 수업 읽기 구독을 취소 가능하게 하고, 화면 종료 뒤 늦게 온 구독도 해제 | public/teacher-question.js, tests/polls.test.js | 여섯 눈 비용 감사 |
| AUD04 | 끝 | 교사 활동 결과에서 번호·별명과 학생 답을 기본 가림으로 하고 교사가 각각 눌러 보게 한다 | public/activity.js, tests/mvp_e2e.py | 여섯 눈 개인정보 감사 |
| AUD05 | 끝 | 학생 질문 제목에 선명한 키보드 초점 표시를 더하고 화면 흐름에서 스타일을 검사 | public/ui-question.css, tests/mvp_e2e.py | 여섯 눈 화면 감사 |
| AUD06 | 끝 | L06 40초 대기 안내와 L07 빠른 성찰 질문 두 가지를 화면 흐름에서 검사 | tests/mvp_e2e.py | 여섯 눈 통합 감사 |
| L01 | 끝 | 감사 2회차 고친 항목 확인 시험 보강(게임 덮개 끝남, 퀴즈 메뉴 숨김, 땅따먹기 별명 없음, 정답 가림) — 화면 흐름 시험에 단계 추가. 화면 흐름 30단계 통과 | tests/mvp_e2e.py, scripts/dev-fake.js | HANDOFF-D2 마지막 상태 |
| L02 | 막힘 | 준비함 화면과 저장 동작 완료, loop-check 통과. app-eval 도구가 이 환경에 없어 마지막 평가 확인 필요 | lib/prep.js, public/runbar.js, public/teacher.js, public/ui-prep.css, public/api.js, public/index.html, rules/firestore.class.rules, tests | BACKLOG-D2 U-D3-2, 사용자 승인 |
| L03 | 끝 | W01 손들기, '다 했어요', '도와주세요'를 교사 좌석표에 표시하고 쪽 변경 때 자동 해제. 브라우저와 전체 관문 통과 | lib/people.js, public/lesson.js, public/seats.js | D3 W01 |
| L04 | 끝 | W02 일반 질문에서 '잘 모르겠어요'를 고르고 제출. 교사만 번호별로 확인하며 미제출과 구별. 전체 관문 통과 | lib/polls.js, public/polls.js, public/teacher-question.js, public/activity.js, tests/polls.test.js, tests/mvp_e2e.py | D3 W02 |
| L05 | 끝 | W07 질문이 뜨면 문항 제목에 초점을 옮기고 판서 색 단추에 색 이름을 읽어 준다. 전체 관문 통과 | public/question.js, public/lesson.js, tests/mvp_e2e.py | D3 W07 |
| L06 | 끝 | W08 40초 대기 안내, 기존 30초 자동 확인은 유지. 가짜 교실과 세 화면 확인 | public/student.js | D3 W08 |
| L07 | 끝 | W05 빠른 질문에 '오늘 얼마나 알았나요', '알게 된 것 한 줄' 추가. 가짜 교실에서 보기형·짧은 글로 확인 | public/teacher-question.js | D3 W05 |
| L08 | 끝 | W04 같은 질문을 새 QID/PID로 다시 내고 앞 회차를 닫는다. asked 연결, 현재 step, 순서 화면 동기화 확인 | public/teacher-question.js, public/runbar.js, lib/polls.js, lib/plan.js, tests/mvp_e2e.py | D3 W04 |
| L09 | 끝 | W06 수업 종료 요약과 최근 30일 지난 수업 읽기 전용 목록. 교사 소유권·기간 시험 통과 | public/teacher.js, public/activity.js, lib/lessons.js, tests/lessons.test.js, tests/mvp_e2e.py | D3 W06 |
| L10 | 끝 | W14 최근 출제한 교사 질문을 3개까지 새 초안으로 다시 쓴다. 새 qid/pid, 답 분리 확인. loop-check 통과 | public/teacher-question.js, tests/polls.test.js, tests/mvp_e2e.py | D3 W14 |
| L11 | 끝 | W10 풀이 보기 재접속을 5, 10, 20, 30초로 늘리고 숨김 화면에서는 멈춘다. 12명 상한과 중복 방지 유지 | public/monitor.js, tests/monitor.test.js | D3 W10 |
| L12 | 끝 | W11 쪽 사본 하나가 실패하면 새 복사를 멈추고 진행 중 작업이 끝난 뒤 할당·파일 정리 | lib/materials.js, tests/materials.test.js | D3 W11 |
| L13 | 끝 | W12 실패한 업로드를 중단해 쪽 할당량과 임시 파일을 정리하고 남은 쪽 수를 안내 | lib/materials.js, public/api.js, public/material-upload.js, tests/materials.test.js, tests/mvp_e2e.py | D3 W12 |
| L14 | 대기 | W17 여러 학생 코드 한꺼번에 새로 뽑아 인쇄 | public/teacher.js, lib/rooms.js | D3 W17 |
| L15 | 대기 | W18 같은 학교망 30명 동시 입장과 틀린 코드 시험 | tests/rooms.test.js, scripts/sim30.js | D3 W18 |
| L16 | 대기 | 사용 방법 쪽(public/help)을 새 화면으로 다시 찍고 글 고치기 | public/help/* | HANDOFF-D2 주의 |
| L17 | 대기 | 화면 CSP 머리 추가(운영 배포 전 조건, 기존 외부 주소 목록 그대로 허용) | server.js, vercel.json | AUD-8dbe9b45 A L3 |
| L18 | 대기 | 게임 세 번째 종류(이미지 생성 환경에서 그림 포함, 개인전과 팀전, 4장 그림 규칙) | lib/game-*.js, public/game-*.js, public/assets/game | 사용자 12-13 "여러 종류" |
| L19 | 대기 | 완료와 도움 신호를 학생 도움말과 설계 문서에 반영 | public/help/student.html, docs/DESIGN.md | L03 W01 |
