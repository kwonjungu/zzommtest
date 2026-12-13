# 디자인팀 줄 C(접근성과 저학년 사용성) 보고

고친 파일: public/ui.js, public/consent.js, public/seats.js(계약 C 줄 파일만). 커밋하지 않았다.

## 한 것
| 파일 | 바꾼 것 |
|---|---|
| ui.js | `show()`가 새 화면의 첫 제목(h1, h2)으로 초점을 옮긴다(키보드와 화면 읽기 프로그램이 새 화면 처음부터 시작). 입력 칸에 바로 초점을 줄 화면은 `show(node, {focus:false})`. `toast()`는 글 길이에 맞춰 3.5초에서 9초까지 보여 주고, 누르거나 Esc 로 닫히며, `toast(글, undefined, {error:true})`면 role alert 로 바로 읽힌다(기존 `toast(글, ms)` 호출은 그대로 동작). 새 도우미 `fieldError(input, 글)`과 `clearFieldError(input)`: 칸 바로 아래에 오류를 글로 보이고 aria-invalid, aria-describedby 를 붙인 뒤 칸에 초점. `errText()`는 429 면 "(N초 뒤에 다시 눌러 주세요)"를 덧붙인다 |
| consent.js | 로그인 단추를 disabled 대신 aria-disabled 로 바꿔 키보드로 닿고 까닭을 들을 수 있게 했다. 동의 없이 누르면 안내 글을 바꾸고 동의 칸으로 초점을 옮긴다. 안내 글(id consent-note)을 체크 칸과 단추에 aria-describedby 로 잇고 aria-live 로 바뀐 글을 읽게 했다. 표에 숨은 제목(caption) |
| seats.js | 좌석 묶음을 role list(항목 없는 잘못된 구조)에서 role group + "좌석표 N칸"으로. 잠시 끊김과 나감 칸에 보이는 짧은 글(끊김, 나감)을 더해 색을 못 구별해도 상태를 안다(접속 중과 안 들어옴은 조용히, 설계 1-3). 끊김은 투명도(0.55, 글자 대비가 떨어짐) 대신 굵은 점선과 옅은 바탕. 좌석 단추 초점 테두리, 움직임 줄이기 설정이면 누름 효과 끔. SEATS_CSS 의 값을 style.css 토큰(var(--hair) 등, 없으면 같은 값)으로 바꿈 |

## 시험
- `node --test tests/people.test.js`: pass 11, fail 0(좌석 상태 계산, 글자 이스케이프, 붉은 점과 그림자 없음 검사 포함).
- 세 파일 모두 ES 모듈로 불러오기 성공. 브라우저로는 돌려 보지 않았다.

## 줄 B(style.css)에 넘길 것
1. 새 클래스의 모양: `.sr-only`(화면에 안 보이고 읽기만), `.field-error`(칸 아래 오류 글, 색과 함께 글자 굵기나 아이콘으로도 구별), `.toast--error`, `.btn-primary.is-disabled`와 `[aria-disabled="true"]`(누를 수 없게 보이는 모양, disabled 를 안 쓰므로 필요).
2. `.seat` 규칙을 style.css 로 옮기면 seats.js 의 SEATS_CSS 는 빈 문자열로 둬도 된다(lesson.js 154행이 주입). 단 tests/people.test.js 166행이 SEATS_CSS 에 '#E5484D' 를 기대하므로 그때 시험도 함께 고친다.

## 줄 A(teacher.js, student.js)에 넘길 것
- 입력 오류를 toast 대신 `fieldError(inp, 글)`로 바꾸면 칸 옆에서 바로 읽힌다(teacher.js 75행 화면 이름, student.js 코드와 별명 칸).
- 코드나 별명 입력 화면은 `show(node, {focus:false})` 뒤 입력 칸에 초점을 주는 편이 저학년에게 낫다.

## 디자인 총괄 A 의 요청(T1-A.md) 대응
1. 알림 읽기: `toast()`가 #toast 에 aria-live(보통 polite, 오류면 assertive)와 role(status 또는 alert)을 매번 붙인다. 부르는 법: `toast('저장했어요')`, 오류는 `toast(errText(e), undefined, { error: true })`.
2. 초점 도우미: `show(node)`가 새 화면의 첫 h1 또는 h2 로 초점을 옮긴다(기본). 입력 칸에 바로 초점을 줄 화면은 `show(node, { focus: false }); inp.focus();`. 화면 일부만 바꾼 뒤에는 `import { focusView } from './ui.js'; focusView();`. 각 화면 맨 위에 h1 하나를 두면 된다(teacher.js, student.js 는 A 몫).
3. 동의 화면 키보드: 동의 칸(체크)은 Tab 으로 닿고 Space 로 표시, 로그인 단추는 동의 전에도 Tab 으로 닿고(aria-disabled) Enter 나 Space 로 누르면 동의 전이면 까닭을 읽어 주고 동의 칸으로 초점을 돌린다. 동의 뒤 Enter 로 로그인. 표는 숨은 제목이 있어 읽기 프로그램이 무엇의 표인지 안다.
