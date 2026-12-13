# T1-B 디자인팀 시각 언어와 토큰 (public/style.css, public/index.html)

커밋하지 않았다. 고친 파일은 public/style.css, public/index.html 둘뿐이다. `npm test` 120개 통과, CSS 괄호 짝 맞음, 굵기 500과 700, 그림자, 그러데이션 없음.

## 한 일
- style.css 를 화면 디자인의 유일한 기준으로 정리했다(D-T01-2). 모든 값이 아래 변수를 거친다. 판서 색은 데이터라 예외.
- 반응형: 1100px 아래(태블릿 가로 1024)에서 좌석표 너비 320px 을 280px 로, 900px 아래(태블릿 세로 768)에서 판서와 좌석표를 위아래로, 640px 아래에서 첫 화면과 코드 카드를 한 줄로. 높이 800px 아래(크롬북 768)에서 도구 막대와 판서 여백을 줄였다. 수업 화면 높이는 100dvh 를 함께 써서 태블릿 주소창에 가려지지 않게.
- 11-1 위반 정리: btn-link 누르는 곳 44px, 초점 고리를 a, select, textarea 까지, code-input 초점에 고리 추가, 학생 화면(kid)에서 small 과 muted 글씨도 20px, kid 안 도구 단추 56px, 움직임 줄이기 설정 존중(prefers-reduced-motion).
- index.html: 본문으로 건너뛰기 링크(.skip), main 에 tabindex="-1"(초점 옮기기 받침), theme-color, description.

## 변수(다른 파일은 값 대신 이것을 쓴다)
| 갈래 | 변수 |
|---|---|
| 색 | --blue, --blue-focus, --ink, --ink-80, --ink-48, --hair, --soft, --parch, --white, --alert(좌석 붉은 점에만), --scrim(주목 덮개) |
| 글꼴 | --font, --w-body(400), --w-strong(600), --fs-caption(13), --fs-small(15), --fs-body(17), --fs-kid(20), --fs-h3(19), --fs-h2(24), --fs-h1(34), --lh-body(1.47) |
| 모서리 | --r-sm(8), --r-lg(18), --r-pill |
| 간격 | --sp-1(4), --sp-2(8), --sp-3(12), --sp-4(16), --sp-5(20), --sp-6(24), --sp-8(32) |
| 누르는 곳 | --tap(44), --tap-kid(56), --press(scale 0.95) |
| 틀 | --topbar-h(52), --side-w(320, 1100px 아래 280), --seat-min(76) |

## 새 클래스와 쓸 줄
| 클래스 | 쓸 곳 | 쓸 줄 |
|---|---|---|
| .board-col | lesson.js 판서 영역 바깥(세로 쌓기, 높이 100%) | F |
| .board-tools | 도구 막대 | F |
| .board-wrap | 캔버스 감싸기(여백, 넘치면 스크롤) | F |
| .board-canvas | 캔버스(흰 바탕, touch-action none) | F |
| .tool | 도구 단추 44px(학생 화면 .kid 안에서는 56px), 눌림 상태는 aria-pressed="true" | F |
| .tool-swatch | 색 단추 글자 크기 22px. 색 자체는 팔레트 데이터라 style 의 color 로만 | F |
| .tool-sep | 도구 묶음 사이 가는 세로줄 | F |
| .lesson-head 또는 .mb-2 | 판서 위 안내 줄 아래 여백 | F |
| .hand-btn | 학생 손들기 단추(56px, 20px) | F |
| .spacer | 막대 안에서 남는 자리 채우기(flex 1) | F, A |
| .seats, .seat, .seat-no, .seat-nick, .seat--stale, .seat--left, .seat--never, .seat--alert, .seat-dot, .seat-alert | seats.js 의 SEATS_CSS 와 같은 모양을 변수로 옮김 | C |
| .seat-state | 좌석 칸 안 상태 글(접속, 끊김, 나감)을 색 없이 글로 | C |
| .seats-summary | 좌석표 위 요약 줄 | C |
| .sr-only | 화면에 안 보이고 읽기만 | C, A |
| .field-error, [aria-invalid="true"] | 칸 아래 오류 글(굵게, 앞에 "!"), 틀린 칸은 잉크 두 줄 테두리 | C |
| .toast--error | 오류 알림. 흰 바탕, 잉크 두 줄 테두리, 앞에 "!" | C |
| button[aria-disabled="true"], .is-disabled | 누를 수 없게 보이는 모양(투명도, 누름 효과 없음) | C |
| .skip | 본문으로 건너뛰기 | index.html 에 넣음 |
| .caption | 13px 작은 글(교사 화면에만) | 모두 |
| [hidden] | 다른 display 규칙에 지지 않게 강제 숨김 | A |
| .narrow | 최대 520px 가운데 | A |
| .row-between | 한 줄 양 끝 정렬, 줄바꿈 허용 | A |
| .input-short | 숫자 칸 120px | A |
| .btn-kid | .kid 밖 학생 단추 56px, 20px | A |
| .btn-warn | 되돌리기 어려운 단추. 파랑 아님, 잉크 두 줄 테두리, 각진 8px, 앞에 ⚠ | A |
| .live-tag | '수업 중' 표. 잉크 테두리 알약, 앞에 ● 와 글자 | A |
| table.seats-table, td.actions | 학생 코드 관리 표. 800px 아래에서 줄마다 카드처럼 쌓이고 단추 줄바꿈 | A |

## lesson.js 인라인 13곳 바꾸는 법(F 또는 통합 담당)
| 지금 인라인 | 바꿀 클래스 |
|---|---|
| canvas 의 display, width, background, touch-action | .board-canvas(이미 붙어 있음, style 지우기) |
| board-wrap 의 padding, overflow, height, box-sizing | .board-wrap(style 지우기) |
| board-tools 의 flex, gap, padding, border, background | .board-tools(style 지우기) |
| 바깥 div 의 flex column, height 100% | .board-col 붙이고 style 지우기 |
| 색 도구 단추 min-height, min-width 와 dot() 의 font-size | .tool 과 .tool-swatch, style 에는 color 만 남김 |
| 도형, 모눈, 채우기 단추 min-height:44px | .tool 붙이고 style 지우기(모눈과 채우기도 aria-pressed 모양을 같이 받음) |
| 쪽 지우기 min-height:44px | style 지우기(button 기본이 44px) |
| 안내 줄 margin-bottom:8px | .lesson-head 또는 .mb-2 |
| 손들기 min-height:56px, font-size:20px | .hand-btn |
| 막대 안 flex:1 빈칸 두 곳 | .spacer |

## 시험 파일 관련(고치지 않음)
seats.js 의 SEATS_CSS 를 빈 문자열로 바꾸면 tests/people.test.js 166행(`S.SEATS_CSS.includes('#E5484D')`)이 깨진다. 좌석 모양은 이제 style.css 에 같은 값으로 있으므로, C 가 SEATS_CSS 를 비울 때 그 줄을 style.css 를 읽어 `.seat-dot` 과 `--alert` 를 확인하는 식으로 바꿔야 한다. 그 전까지는 SEATS_CSS 를 남겨 둬도 겹치기만 할 뿐 모양은 같다.

## 화면 검수(T1-E) 반영
| 검수 | style.css 에서 한 것 | 화면 파일이 해야 할 것(B 는 고치지 않음) |
|---|---|---|
| E1 '처음으로' 29px | 학생 화면(.kid) 안 .btn-link 도 56px, 20px | 없음(코드 화면이 kid:true 라 바로 적용) |
| E3 틀린 글자 안내 | .kid 안 흐린 글을 --ink-80(약 12.6:1)으로, role=alert 에 글이 있으면 굵게, .field-error(앞 "!", 굵게), 틀린 코드 칸 aria-invalid 면 잉크 3px 테두리 | student.js: 틀린 글자일 때만 입력칸에 aria-invalid="true", 안내 줄에 field-error 클래스를 붙이고 맞으면 뗀다. 틀린 글자를 모두 알려 주기 |
| E4 '들어가기' 흐림 | 누를 수 없는 주 단추를 투명도 대신 옅은 회색 바탕, 점선 테두리, 진한 글자(약 11:1)로 | student.js: 빈칸일 때도 "8자리를 다 넣으면 눌러요" 안내 글 |
| 키보드 초점 | a, select, textarea 까지 고리, 코드 칸은 마우스로 눌러도 고리, 학생 화면 고리 3px, 동의 상자는 글줄 테두리에 고리 | 없음 |
| E6 동의 체크 | 상자 28px, 글줄 전체를 테두리 상자(56px 이상)로 보여 누르는 곳임을 알림, 체크하면 테두리 진하게 | 없음(이미 label.check 안에 input) |
| E9 본문 폭과 정렬 | 폭 규칙을 정함: 읽는 화면 .measure(720px 가운데), 입력 화면 .narrow(520px 가운데), 목록 화면 .view 기본(1120px). 모두 가운데 | consent.js 40행 section 의 style:'max-width:720px' 를 지우고 class 에 measure 를 더한다 |
