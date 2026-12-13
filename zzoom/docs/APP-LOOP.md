# 앱 스스로 개선 고리 — 팀 일곱 역할의 아주 자세한 작업서

이 문서는 **판단력이 약한 모델도 그대로 따라 하면 되도록** 썼다. 모르면 추측하지 말고 표를 본다. 표에 없으면 docs/LOOP-QUESTIONS.md 에 적고 다음 일로 간다.
먼저 docs/LOOP.md 0장(절대 하지 않는 일)과 1.5장(네 겹 고리)을 읽는다. 이 문서는 그 위에서 '무엇을 고칠지 스스로 찾는' 부분이다.

## 한 바퀴 전체 흐름
```
① 정찰(측정) → ② 분류(고를 것 하나) → ③ 설계(작은 계획) → ④ 제작(시험 먼저) → ⑤ 시험(관문) → ⑥ 검토(여섯 눈) → ⑦ 기록 → 다시 ①
```
한 모델이 일곱 역할을 차례로 맡아도 된다. 역할을 바꿀 때마다 그 역할의 절만 다시 읽는다.

---

## ① 정찰 — 앱을 돌려 숫자와 증거를 모은다
**언제**: 매 바퀴 처음. 백로그 '대기'가 3개 이상이면 건너뛰고 ②로.
**명령**
```
node scripts/dev-fake.js 3395 &          # 흉내 서버(실제 저장소 안 씀)
python scripts/app-eval.py http://localhost:3395 docs/loop/metrics.json
CLASS_FEATURES=quiz node scripts/dev-fake.js 3396 &   # 퀴즈와 게임 켠 상태도
```
**모아야 할 것(정찰 메모 docs/loop/scout-<날짜시각>.md 에 그대로 붙인다)**
1. app-eval 결과 한 줄과 docs/loop/metrics-baseline.json 과 비교한 차이(나빠진 숫자에 ▼ 표시).
2. `screens` 에서 smallTargets, smallText, overflow, extraPrimary 가 0 이 아닌 화면 이름과 smallList.
3. `errors` 전부.
4. `SKIP_EMULATOR=1 npm test` 실패 이름.
5. 아래 '일 찾기 목록' 7가지를 위에서부터 훑어 찾은 것.

**일 찾기 목록(이 순서대로 본다)**
| 순서 | 어디서 | 어떻게 | 찾은 것을 이렇게 적는다 |
|---|---|---|---|
| 1 | app-eval 의 errors | 그대로 | "화면 오류: <메시지>" |
| 2 | app-eval 의 overflow, smallTargets, smallText, extraPrimary | 0 이 아닌 화면 | "<화면>@<크기> 작은 누름 칸 n개: <smallList>" |
| 3 | docs/loop/metrics-baseline.json 보다 나빠진 숫자 | 비교 | "회귀: <숫자 이름> <전>→<후>" |
| 4 | 감사 보고서의 '기록만' 항목 | docs/advisor/rounds/CLOSE-*.md | "감사 기록: <번호> <한 줄>" (다섯 바퀴에 하나만 올린다) |
| 5 | 코드의 할 일 표시 | `grep -rn "TODO\|FIXME\|나중에\|임시" lib public --include=*.js` | "코드 메모: 파일:줄 내용" |
| 6 | 설계서에 있는데 안 만든 것 | docs/DESIGN.md 7장과 12장을 lib, public 과 대조 | "미구현: <기능 이름>(설계서 절 번호)" |
| 7 | 사용 방법 쪽과 화면이 다름 | public/help/*.html 의 단추 이름을 화면 코드에서 grep | "도움말 어긋남: <옛 이름>" |

---

## ② 분류 — 찾은 것 가운데 하나만 고른다
아래 표의 **위에서부터 처음 맞는 줄**을 고른다. 점수 계산하지 않는다.

| 우선 | 조건 | 할 일 크기 상한 |
|---|---|---|
| 1 | 시험 실패, 화면 오류 | 원인만 |
| 2 | 개인정보나 보안 냄새(학생 정보가 TV에, 다른 반 접근, 정답 새기) | 작게 |
| 3 | 회귀(기준보다 나빠짐) | 되돌리거나 작게 |
| 4 | 학생 화면(kid) 작은 글씨, 작은 누름 칸, 넘침 | 화면 하나 |
| 5 | 선생님 화면 넘침, 작은 누름 칸, 주 단추 둘 이상 | 화면 하나 |
| 6 | 백로그 docs/LOOP-BACKLOG.md 맨 위 '대기' | 항목 그대로 |
| 7 | 도움말 어긋남 | 쪽 하나 |
| 8 | 미구현 기능 | **설계서에 '사용자 결정' 표시가 있으면 하지 않는다.** 없으면 가장 작은 한 조각만 |
| 9 | 코드 메모, 감사 기록 | 한 줄짜리만 |

고른 것을 백로그 맨 위에 `| A<번호> | 진행 | <한 줄> | <파일> | 정찰 <날짜> |` 로 넣는다. 번호는 A01, A02… 이어서.
**하지 않을 것**: 둘 이상 한꺼번에, 파일 다섯 개 넘게 바꾸는 일, 새 라이브러리, 화면 전체 다시 짜기, 사용자 결정 바꾸기.

---

## ③ 설계 — 다섯 줄 계획
docs/loop/<번호>.md 를 만들고 맨 위에 쓴다.
```
목표: (학생이나 선생님이 무엇을 할 수 있게 되나, 한 문장)
완료 기준: (시험 이름 또는 app-eval 숫자, 예: "학생 질문@phone smallTargets 0")
바꿀 파일: (최대 5개)
위험: (개인정보, 권한, 비용 가운데 걸리는 것. 없으면 '없음')
되돌리기: git revert <커밋> 한 번으로 되는가(예/아니오, 아니오면 더 작게 나눈다)
```

## ④ 제작 — docs/LOOP.md 1.5장 ① 극소 고리 그대로
- 화면 크기 문제는 **CSS 만** 먼저 시도한다(public/ui-*.css). style.css 의 변수(--tap, --tap-kid, --fs-kid)를 쓴다. 숫자를 직접 쓰지 않는다.
- 서버를 바꾸면 tests/<그 파일>.test.js 에 시험을 더한다. 화면 흐름을 바꾸면 tests/mvp_e2e.py 에 단계를 더한다.
- 글은 쉬운 높임말. '견주다' 대신 '비교하다'. 가운뎃점과 화살표 나열 금지.

## ⑤ 시험 — 관문
```
bash scripts/loop-check.sh
python scripts/app-eval.py http://localhost:3395 docs/loop/metrics.json
```
- loop-check 가 '관문 통과'가 아니면 ④로.
- app-eval: **어느 숫자도 기준(metrics-baseline.json)보다 나빠지면 안 된다(래칫).** score 가 같거나 오르고, 완료 기준 숫자가 맞으면 통과. 나빠지면 ④로, 세 번 실패하면 되돌리고 '막힘'.
- 통과하면 기준을 새 값으로 바꾼다: `cp docs/loop/metrics.json docs/loop/metrics-baseline.json`(이 파일도 커밋).

## ⑥ 검토 — 여섯 눈(각자 따로, 앞 눈 결과를 보지 않고)
각 눈마다 `.claude/skills/class-audit-standards/` 의 그 역할 기준과 아래 세 질문에 '예/아니오'로 답해 docs/loop/<번호>.md 에 적는다. '아니오'가 하나라도 있으면 ④로.
| 눈 | 세 질문 |
|---|---|
| 보안 | 학생이 선생님 경로를 부를 수 없나? 다른 반 lid, rid 로 막히나? 정답이 마감 전에 학생 응답에 없나? |
| 개인정보 | 새로 저장하는 학생 정보가 없나? 선생님 화면(TV)에 학생별 답, 꼴찌, 0점이 기본으로 안 보이나? 외부로 나가는 것이 없나? |
| 저장소 | 쓰기가 트랜잭션이거나 같은 요청을 두 번 받아도 안전한가? 정리(lib/purge.js)가 새 경로를 지우나? 같음 조건 하나 질의인가? |
| 화면 | 세 크기 사진을 직접 봤나? 주 단추 하나인가? 키보드로 되나? |
| 통합 | Vercel require 가 글자 그대로인가? 기능 스위치(CLASS_FEATURES)를 꺼도 화면이 안 깨지나? 다른 화면 흐름 시험이 그대로 통과하나? |
| 비용 | 새 반복 호출에 간격, 상한, 화면 안 보일 때 멈춤이 있나? 30명 기준 호출 수를 적었나? 끝나면 구독을 끄나? |

## ⑦ 기록
- docs/loop/<번호>.md 맨 위에 점수 줄(LOOP.md 1.5장). 8점 미만이면 ④로.
- 백로그 상태 '끝'. 커밋, feat/phase1 에 합치고 `git push origin feat/phase1`.
- 같은 종류 결함이 두 번째면 ⑥ 표에 질문 한 줄을 더한다. 일찾기 목록에서 세 바퀴 동안 아무것도 안 나온 줄은 그대로 둔다(지우지 않는다).

---

## 그림 담당(이미지 생성 환경일 때만, ④ 안에서)
1. 기존 그림을 먼저 본다: public/assets/theme/jjumi-hello.svg, public/assets/game/*.svg.
2. 생성 지시문에 꼭 넣을 말: "flat vector, purple #6D4AE8 rounded speech-bubble mascot with dot eyes and yellow cheeks and a small yellow pencil on head, thick outline, no text, no logo, transparent background, kid friendly, not scary".
3. 결과를 WebP 로 줄여(긴 변 1024 이하, 150KB 이하) public/assets/ 아래에 넣고 `node scripts/check-assets.js`.
4. 화면에서 세 크기로 보고, public/assets/CREDITS.md 에 "파일, 만든 모델, 날짜" 한 줄.
5. 사람 얼굴, 실제 학교, 다른 회사 캐릭터와 닮았으면 버린다.

## 막혔을 때 표
| 증상 | 할 일 |
|---|---|
| 흉내 서버 포트가 이미 쓰임 | 다른 포트(3397~3399) |
| Playwright 브라우저 없음 | `python -m playwright install chromium`(권한 없으면 사용자 공간에 설치), 그래도 안 되면 ⑤의 app-eval 을 건너뛰고 항목을 '확인 필요' |
| 시험이 시간 문제로 가끔 실패 | 같은 명령 두 번 더. 세 번 중 한 번이라도 실패면 실패로 본다 |
| 어느 파일을 고칠지 모름 | `grep -rn "<화면의 단추 글자>" public` 로 찾는다 |
| 같은 항목 세 번 실패 | 되돌리고 '막힘', 다음 항목 |
| 질문이 5개 넘음 | 멈추고 docs/HANDOFF-D2.md 에 고리 상태 |

## 웹에서 도는 환경(짓다 같은 곳)에서
- 이 고리는 **명령을 실행할 수 있는 작업 공간(셸, Node 22, Python)** 이 있으면 웹에서도 그대로 돈다. 서버와 브라우저는 그 작업 공간 안에서만 뜬다(localhost). 실제 운영 서버나 저장소에는 닿지 않는다.
- 브라우저를 못 띄우는 곳이면 '좁은 관문'으로 돈다: `SKIP_EMULATOR=1 npm test` 와 `node scripts/check-assets.js` 만 통과시키고, 화면을 바꾼 항목은 상태를 '확인 필요'로 둔다. 서버와 시험만 바꾸는 항목(②의 우선 1, 2, 3, 6)을 먼저 고른다.
- **한 항목이 끝나면 사람에게 묻지 말고 바로 다음 바퀴(①)로 간다.** 대답을 기다리는 말("계속할까요?")로 끝내지 않는다. 멈출 때는 docs/LOOP.md 5장의 조건일 때뿐이다.
- 끊길 수 있으니 항목마다 커밋하고 `git push origin feat/phase1` 한다. 다시 시작하면 docs/LOOP-BACKLOG.md 에서 '진행' 항목부터 이어 간다(git log 로 어디까지 했는지 본다).
