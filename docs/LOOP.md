# 재귀 개선 고리(자율 실행용) — 2026-12-13

토큰 제한이 없는 중간 품질 모델이 사람 없이 이 앱을 계속 좋게 만드는 순서다. **이 문서만 읽고 따른다.** 판단이 애매하면 하지 말고 `docs/LOOP-QUESTIONS.md` 에 적고 다음 일로 넘어간다.

## 0. 절대 하지 않는 일(어기면 고리 중단)
- 운영 배포(`vercel deploy --prod`), Firebase 규칙이나 Storage 규칙 게시, `main` 가지 푸시, 강제 푸시.
- 실제 Firebase, Firestore, Redis, Storage 접속. 운영 키 읽기, 출력. 외부 AI(Solar 등)에 실제 요청. 시험은 모두 흉내 서버와 가짜 저장소로 한다.
- 학생 실명, 연락처, 사진 같은 개인정보를 코드, 시험, 그림에 넣기. 가상 학생 이름은 '별빛', '바다' 같은 별명만.
- 동의서 문구와 판 번호(CONSENT_VER), 사용자 결정(docs/advisor/BACKLOG-D2.md 끝, docs/DESIGN.md 13장) 바꾸기. 바꿔야 하면 질문 목록에 적는다.
- 시험을 지워서 통과시키기, 시험 기대값을 근거 없이 바꾸기.
- ../AIroom 고치기(읽기만).

## 1. 한 바퀴(작업 하나)
1. `docs/LOOP-BACKLOG.md` 에서 맨 위의 '대기' 항목 하나를 '진행'으로 바꾼다. 하나만 한다.
2. 새 가지: `git switch -c loop/<번호>-<짧은이름> feat/phase1`.
3. 관련 파일과 근거 문서(항목에 적힌 것)를 읽는다. 바꿀 파일은 항목의 '파일' 칸 안에서만. 넓혀야 하면 질문 목록.
4. **고치기 전에 실패하는 시험을 먼저 쓴다**(서버는 tests/*.test.js, 화면 흐름은 tests/mvp_e2e.py 나 새 Playwright 스크립트). 실패를 확인한다.
5. 가장 작게 고친다. 큰 정리(리팩터링)는 따로 항목으로 올린다.
6. `bash scripts/loop-check.sh` 가 끝까지 0 으로 끝나야 한다(단위 시험, 문법, 화면 흐름 26단계 이상, Vercel 묶음 규칙).
7. 화면을 바꿨으면 390x844, 820x1180, 1366x768 로 찍어 **직접 본다**(scratchpad 폴더, 저장소 밖). docs/advisor/UI-BRIEF.md 기준(직관성, 간결성, 보라 테마, 학생 56px와 20px, 선생님 44px, 색만으로 상태 표시 금지, 그림자 금지).
8. 스스로 감사: `.claude/skills/class-audit-standards/` 의 해당 역할 기준표로 자기 변경을 점검해 `docs/loop/<번호>.md` 에 열 줄 안으로 남긴다(무엇, 왜, 시험, 남은 위험).
9. 커밋(메시지 끝 줄 `Co-Authored-By: <모델 이름>`), `git switch feat/phase1 && git merge --no-ff loop/<...>`, 다시 `bash scripts/loop-check.sh`. 실패하면 되돌리고(`git merge --abort` 또는 `git revert`) 항목을 '막힘'으로.
10. 항목을 '끝'으로 바꾸고 결과 한 줄. `git push origin feat/phase1` 는 해도 된다(운영 배포 아님).

## 2. 다섯 바퀴마다
- 전체 감사: `.claude/agents/audit-*.md` 여섯 역할로 새 감사관을 띄우거나, 같은 모델이 역할마다 따로(앞 결과를 보지 않고) 점검해 `docs/advisor/rounds/AUD-LOOP-<n>-<역할>.md`.
- 결함은 '고침/기록만/버림'을 docs/advisor/AUDIT-TEAM.md 끝 '아스트라의 감사 종결권' 기준으로 가른다(실제 교실 피해, 개인정보와 보안, 고치는 비용). '고침'만 백로그 맨 위에 넣는다. 보안이나 개인정보 '중간' 이상은 반드시 고침.
- 아스트라(Codex gpt-6.3-astra)를 쓸 수 있으면 그 판단을 따른다.

## 3. 백로그가 비면
조언관 다섯 관점(.claude/agents/advise-*.md)으로 제안을 만들고 .claude/skills/class-advise/references/ 기준표로 점수를 매겨 상위 다섯을 백로그에 넣는다. 사용자 결정이 필요한 것은 질문 목록으로.

## 4. 그림 만들기(이미지 생성이 되는 환경)
- 넣을 곳: `public/assets/theme/`(캐릭터 쭈미, 아이콘), `public/assets/game/`(게임). 이미 있는 그림의 화풍을 먼저 본다(쭈미는 보라 #6D4AE8 말풍선 몸, 점 눈, 노란 볼, 머리 위 노란 연필).
- 규칙: 글자 없음, 로고 없음, 실제 사람 얼굴 없음, 무섭거나 폭력적인 것 없음, 다른 서비스 캐릭터와 닮지 않게, 팀은 색과 모양 둘 다로 구별. 교실 TV 뒷자리에서도 보이게 굵고 단순하게.
- 형식: 가능하면 SVG(손으로 쓴 깨끗한 코드, 스크립트와 외부 주소 금지). 비트맵이면 WebP, 긴 변 1024px 이하, 한 장 150KB 이하, 투명 배경. 원본은 저장소 밖에 두고 최종본만 넣는다.
- 넣은 뒤 화면에서 직접 보고, `node scripts/check-assets.js` 로 크기와 금지 요소를 검사한다. 출처(생성 모델 이름, 날짜)를 `public/assets/CREDITS.md` 에 한 줄.

## 5. 멈출 때
- loop-check 가 같은 항목에서 세 번 실패하면 그 항목은 '막힘'으로 두고 다음으로.
- 질문 목록이 5개를 넘거나, 0장의 일이 필요해지면 멈추고 사람을 기다린다.
- 멈출 때는 docs/HANDOFF-D2.md 맨 아래에 '고리 상태' 다섯 줄을 남긴다.
