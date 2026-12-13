# 인수인계 (2026-12-13, 계정 전환 직전) — 다음 세션은 이것부터 읽는다

## 한 줄 상태
초기 앱은 운영 중(https://zzoom-class.vercel.app, 0c869db 이전 화면까지). 주 가지 feat/phase1 최신은 동의서 2판과 검토 고리 문서까지 푸시됨. 지금은 **검토 고리(감사 6 + 조언 5) 진행 중**이고, 퀴즈 화면과 게임은 별도 작업 폴더에 있어 아직 안 합쳤다.

## 사용자 결정(오늘)
- UI 기준: 직관성, 간결성. 보라 테마와 캐릭터 쭈미(하이러닝 분위기만 참고).
- 과목 탭을 한 수업 안에 여러 개, 수업 내용은 쭘 회의 안건처럼 언제든 추가. 다른 과목 준비 중에도 학생 화면은 그대로, 「학생에게 띄우기」로만 바뀜.
- 학생 풀이 동시 보기, 활동 결과 실시간, 퀴즈 결과 보기, 코스웨어(만들기-내주기-결과), 자동 문항 만들기 켜기 동의.
- 동의서 2판: 맡기는 곳에 Upstage 추가(완료, 운영에는 아직 안 올림).
- 퀴즈 출제 지침 q2: 쉬움 5 보통 4 도전 1, 생활 예시 허용(everyday 표시와 선생님 확인), 학생이 자주 하는 착각 보기, 다정한 '~해요' 풀이(lib/quiz-gen.js).
- 게임: 블루킷 같은 실시간, 여러 종류, 개인전과 팀전, 땅따먹기. 재미와 UI 가 중요.
- 비용: 일상 작업은 제미나이(agy)나 Codex gpt-6.2-sol, 가상 학생은 JEV(`jev ask`, state 는 영어만. 한국어는 http_400).
- 낱말: '견주다' 대신 '비교하다'(전역 설정에 넣음).
- 감사 고리를 유기적으로 계속 돌린다(사용자가 말하기 전에 할 일을 찾아서).

## 작업 폴더(git worktree)
| 폴더 | 가지 | 상태 | 다음 할 일 |
|---|---|---|---|
| zzoom-class | feat/phase1 | 감사 대상 고정(후보 974c2510f2be1d0c, 기준 b7133f1). 감사 중에는 고치지 않는다 | 감사 결과로 결함 고치기 |
| zzoom-team-quizui | ui/quizui | 58c21a2 퀴즈 화면 완성. QUIZ-SERVER-TODO.md 를 Codex gpt-6.2-sol 이 처리 중(커밋 안 함) | 결과 확인, 시험, 커밋 → feat/phase1 에 합치기 → 수업 화면 「+ 내용 추가」에 퀴즈 연결, 학생 전달 길(수업 문서 step 에 퀴즈 회차) |
| zzoom-team-game | ui/game | 095082a 엔진과 두 게임(방울배, 땅따먹기). 커밋 안 된 화면 파일 11개 진행 중 | 남은 파일 확인과 커밋, 제미나이 그림 끼우기, JEV 가상 학생 30명 시험(scripts/virtual-students.js), 합치기 |
| zzoom-team-design | ui/design | 제미나이 그림. public/assets/theme(이미 주 가지에 들어감), public/assets/game(23종, 검사 통과, 아직 게임 폴더로 안 옮김) | 게임 팀이 가져가지 못했으면 직접 복사 |
| zzoom-team-entry, -question, -quiz, -monitor | 끝나서 이미 합침 | 지워도 됨 |
| zzoom-deploy | deploy-phase1 | 옛 배포용 | 무시 |

## 검토 고리(docs/advisor/ORCH-D2.md)
- 감사 보고서: docs/advisor/rounds/AUD-974c2510-r1-{A~F}.md. 끊겼으면 없는 역할만 새로 띄운다(.claude/agents/audit-*.md 를 읽게 한 general-purpose).
- 조언 제안서: docs/advisor/rounds/ADV-d2-{teacher,learning,inclusion,tech,market}.md. 지금 teacher, learning, market 있음. 다 모이면 class-advise 3단계(합치기) → 아스트라 판정(codex exec -m gpt-6.3-astra -s read-only).
- 장부: docs/advisor/audit-ledger.md 에 회차 기록. 같은 후보 2회 연속 전원 PASS 면 사용자에게 운영 배포를 묻는다.
- 비슷한 서비스 조언 상위: 선생님 화면 끊겨도 학생 유지, 수업 끝 기록 한 장, "잘 모르겠어요" 단추, 풀이 둘 나란히.

## 확인 방법
- 단위 시험: `SKIP_EMULATOR=1 npm test`(약 280개, 마지막 277 통과 0 실패 1 건너뜀)
- 화면 흐름: `node scripts/dev-fake.js 3310` 뒤 `python tests/mvp_e2e.py http://localhost:3310 <사진 폴더>`(26단계 통과)
- 미리보기 배포: `vercel deploy --yes`, API 확인은 `vercel curl <주소>/api/...`. 운영은 `vercel deploy --prod --yes`(사용자 승인 뒤).
- 바탕화면 쭘수업-배포.cmd 로 사용자가 직접 운영 배포 가능.

## 주의
- Vercel 함수: require 는 글자 그대로, public 의 ES 모듈을 서버에서 부르지 않는다(lib/shapes.js 는 scripts/build-shapes.js 로 만든 사본). tests/server.test.js 가 지킨다.
- Storage 규칙 게시 완료(class/ 잠금, 되돌리기 98bd9ac9-...). AIroom storage.rules 는 feat/meeting 에만 반영됨.
- plan, assets, drafts Firestore 규칙은 소스만 있고 게시 안 함(화면은 서버를 거쳐 읽음).
- 사용 방법 쪽(public/help)은 옛 화면 기준이라 새 화면으로 다시 찍어야 함(일상 작업 → agy 나 gpt-6.2-sol).

## 2026-12-13 마지막 상태(세션 끝)
- 주 가지 feat/phase1(6bfaf0f 이후): 퀴즈와 퀴즈 게임 합침, 감사 2회차 결함 고침 완료(게임 덮개 'end', 기능 끄면 퀴즈 메뉴 숨김, 땅따먹기 별명, 판 열기 트랜잭션, 재시도 물러남, 퀴즈 결과 가림, 순위 위 5명, 무효 트랜잭션, 그만하기로 회차 닫기). 시험 341개 중 340 통과, 실패 0. 운영 주소에는 아직 안 올림.
- 감사: 아스트라 종결권 규칙(docs/advisor/AUDIT-TEAM.md 끝). 2회차 판단은 CLOSE-7446e64a-{A,B,C,F}.md(모두 "고친 항목만 확인"). D, E 는 판단 전이지만 결함은 모두 고침.
- 다음 할 일: ① 고친 항목만 확인 감사(A L3·L4, B M1·M2·L2·L4, C L1·L3, D D1~D5, E H1·M1·M2, F F2-2) ② 아스트라 종결 판단 ③ 사용자 승인 뒤 운영 배포.
- 수업 준비함과 '내기' 단추(사용자 결정 U-D3-1, U-D3-2): 가지 ui/prep(푸시함). 서버, 규칙 소스, 정리, '내기' 단추는 커밋됨. 화면 연결은 미완(wip 커밋). 이어서 끝낸 뒤 feat/phase1 에 합친다.

## 고리 상태
끝낸 항목: L01 화면 흐름 시험, L03 완료와 도움 신호 통합, L04 불확실 응답, L05 질문 초점과 색 이름, L06 대기 안내, L07 빠른 성찰 질문, L08 같은 질문 다시 묻기, L09 수업 요약과 지난 수업.
진행 중: 없음.
막힘: L02 준비함 기능은 구현과 loop-check 완료. app-eval 실행 파일과 GitHub 인증이 없어 마지막 평가와 푸시 대기.
질문 수: 1(답변 완료).
다음 할 일: L10 최근 질문을 다시 쓰는 흐름을 살핀다.

## 2026-12-13 오후 — 운영에 퀴즈 켬
- 사용자 지시로 운영에 `CLASS_FEATURES=quiz` 를 넣고 0f34ff5 를 다시 배포(앱 코드는 전과 같음). 퀴즈, 퀴즈 게임, AI 자동 만들기 메뉴가 보인다. 끄려면 이 값을 지우고 다시 배포.
- Firestore 규칙은 이미 quiz 를 담고 있어(판 5881eb97) 새로 게시하지 않았다.
- **확인 안 한 것**: 실제 로그인으로 퀴즈 한 바퀴, Upstage 실제 호출(지금까지 가짜로만 시험). 사용자가 눌러 보고 알려 주기로.
- 짓다 작업분(L01~L10)과 갈래 A, C, E 는 운영에 없다. claude/loop 에서 합친 뒤 감사하고 올린다.

## 2026-12-13 저녁 — 합친 판 종결
- L01부터 L10(외부 모델)과 갈래 A, C, E(Claude)를 합쳐 아스트라 R3 감사를 받음. 세 번 만에 **종결**(docs/advisor/rounds/CLOSE-7290708.md). 관문 통과: 단위 393, 화면 33단계, 학생 11단계.
- 성적: 앱 33.7점에서 75.7점, 퀴즈와 게임 0점에서 100점.
- 운영은 아직 f8025b0(퀴즈 켬, PDF 고침). 합친 판 배포는 사용자 승인 대기. 규칙 게시는 필요 없음.
- 다음 할 일: L11, L14, L16, L19, L18(설계안 있음). 외부 모델은 `git fetch origin && git reset --hard origin/feat/phase1` 로 맞추고 L11 부터.
- 작업 폴더 zz-lane-A, C, E 의 node_modules 는 연결 폴더(junction)다. 폴더를 지우기 전에 연결부터 끊을 것(원본이 지워질 수 있음).

- **사용자 결정 U-D4(2026-12-13):** 공용 기기도 수업이 끝날 때 출입증을 지우지 않는다("사용자 예외로 로컬에 저장된 정보는 쭉"). 아스트라 R4-05 의 권고(지우기)를 사용자가 거절함. 앞 학생이 '나가기'를 누르지 않으면 다음 학생이 그 번호로 들어갈 수 있다는 위험은 선생님이 알고 정한 것. 동의서 4판 문구는 사용자가 확인함.

## 2026-12-13 밤 — R4 종결
- 오류 점검 4팀(실물 대조, 선생님 하루, 학생 30명, 보안과 개인정보)과 아스트라 R4 를 네 번 돌려 **종결**(docs/advisor/rounds/CLOSE-9d7e776.md).
- 새 기능: 퀴즈 도우미 쭈미(lib/quiz-agent.js), 글자 읽기 OCR(lib/quiz-ocr.js), 동의서 4판(사용자 확인), AI 시간당 80회와 하루 300회.
- 퀴즈 시험장: `python scripts/quiz-lab.py <폴더>` — 자료 17종으로 퀴즈 만들기 전 과정. 가짜 Upstage(scripts/fake-solar.js)를 써서 서버 길은 진짜로 지난다.
- 받아들인 위험: U-D4(공용 기기 출입증 유지). 기록만: 반 지우기 기능 없음, 창 두 개 탭 맞춤.
- 아직: 진짜 Upstage 로 쭈미와 OCR 시험, 운영 배포(사용자 승인 필요).
