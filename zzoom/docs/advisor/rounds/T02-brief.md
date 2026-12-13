# 차례 T02 요청 — 세 팀 작업물 전체 검토와 다시 시작 판정

> 받는 이: Codex gpt-6.3-astra(high). 역할과 답 형식은 docs/advisor/ADVISOR-BRIEF.md 1장과 5장. 읽기 전용.
> 사용자 요청(2026-12-12): "모든 부분에 손실 없이 모든 에이전트 작업물을 검토해서 다시 시작해. 적극 아스트라와 소통해."

## 지금 상태
- 브랜치 feat/phase1, 마지막 커밋 988458e(1단계 확정, 감사 4차와 5차 연속 PASS, 운영 배포됨). 그 뒤 세 팀 작업물은 **아직 커밋하지 않은 채** 작업 폴더에 있다(고친 파일 13개, 새 파일 50개). 실행자가 커밋 없이 따로 백업해 두었다.
- 세 팀 계약: docs/advisor/TEAMS-CONTRACT.md. 지난 판정: docs/advisor/rounds/T01-advisor.md.
- 갈래별 보고서: docs/advisor/rounds/T1-A.md(화면 구조), T1-B.md(토큰과 반응형), T1-C.md(접근성), T1-E.md(운영 화면 검수, 캡처 docs/advisor/shots/), T1-F.md(판서 공개 범위 고정), T1-I.md(과제), T1-J.md(투표), T1-Q1.md(글 뽑기와 Solar), T1-Q2.md(퀴즈 서버), T1-Q3.md(3D 미로 Astray).
- 실행자가 서버 연결을 했다: server.js 라우터 목록에 tasks, polls, quiz, quiz-gen 추가, public/api.js 에 teacherPatch, teacherGet, teacherCall, studentCall, quizGenerate 추가.
- 디자인 마무리 갈래(갈래끼리 넘긴 일: student.js 오류 표시, consent.js 폭, seats.js 스타일 옮기기와 시험, lesson.js 직접 지정 크기 13곳, 늦은 각자 획 안내)는 세션이 끝나면서 **중간에 멈췄다**. 어디까지 했는지 확실하지 않다(T1-DI.md 없음).
- 시험: node --test tests/*.test.js 140개 통과.
- 사용자 결정: 미니 게임은 3D 미로(T01 추천 2048 과 다름). Solar 열쇠와 Upstash 요금제는 아직 사용자 확인 전.

## 판단해 줄 것 (정말 중요한 것만)
1. **손실과 충돌**: 갈래끼리 같은 파일을 겹쳐 고쳐 서로의 작업을 덮었거나, 보고서에 했다고 적었는데 코드에 없는 것이 있는가(특히 seats.js, lesson.js, student.js, teacher.js, style.css 와 tests/people.test.js). 멈춘 디자인 마무리 갈래가 반쯤 고친 흔적이 위험한가.
2. **보안과 개인정보**: 과제, 투표, 퀴즈 서버가 1단계 원칙(권한 문서 ver 와 sid, 닫힌 수업, 정답 격리, class_ 와 class: 접두사, 색인 없는 질의, 외부 AI 에 학생 자료 금지)을 지키는가. 3D 미로의 격리(iframe sandbox, postMessage 출처 검사, CSP)가 충분한가.
3. **다시 시작 순서**: 커밋 단위(한 번에 할지 갈래별로 나눌지), 화면 연결(과제, 투표, 퀴즈를 teacher.js, student.js, lesson.js 에 붙이기)과 디자인 마무리의 순서, 독립 감사 관문, 운영 배포 조건.
4. Solar 열쇠, Upstash 요금제 없이 할 수 있는 것과 없는 것.

## 실행 명령 쓰는 법
실행자가 병렬로 돌릴 작업 줄로, 같은 파일을 두 줄이 고치지 않게. 커밋, 푸시, 운영 배포, 규칙 게시는 사용자 승인 뒤(사용자가 방금 커밋과 푸시를 멈췄다). 결과: docs/advisor/rounds/T02-advisor.md.
