# T2-A 디자인 총괄(C-T02-1) 결과

고친 파일: public/student.js, public/teacher.js. app.js 는 고칠 것이 없었다. 커밋하지 않았다.

## 한 것
- 학생 코드 칸(student.js codeView): 틀린 글자를 첫 글자 하나가 아니라 **모두**(겹치면 한 번) 칸 아래 오류(fieldError, aria-invalid)로 알린다. 예: 'O', 'I' 는 코드에 없는 글자예요.
- 학생 코드 관리 표(teacher.js seatsView):
  - 단추 칸 클래스를 `row` 에서 style.css 189행의 `td.actions` 로 맞췄다(좁은 화면 줄바꿈이 이제 적용됨).
  - 표에 숨은 제목(caption, sr-only)과 머리 줄(번호, 할 일)을 넣고 번호 칸을 줄 머리(th scope=row)로 바꿨다. 화면 읽기 프로그램이 "3번, 코드 새로 뽑기"처럼 읽는다. style.css 의 thead 숨김 규칙(800px 이하)과도 맞는다.
  - 내보내기 단추의 btn-warn 을 나중에 querySelectorAll 로 붙이던 것을 만들 때 바로 주게 했다.
- 기존 동선 보존: 첫 반 만들기, 수업 열기 한 번, 접어 둔 새 반 만들기, 반 카드에서 '학생 코드 관리'로 가는 연결(121행)은 그대로다.
- 초점: show() 가 새 화면 제목으로 초점을 옮기고(ui.js), 코드 입력 화면만 입력칸으로 초점을 준다(저학년이 바로 칠 수 있게, 기존 결정 유지). 새 반 만들기 접기와 펴기는 입력칸 또는 제목으로 초점을 옮긴다(기존).

## 시험
- node --check: student.js, teacher.js, app.js 통과
- node --test tests/*.test.js: 155개 통과, 실패 0
- 브라우저로는 돌려 보지 않았다.

## B(style.css)에게
- `table.seats-table th` 에 걸린 parch 바탕이 이제 줄 머리(번호 칸)에도 들어간다. 머리 줄만 바탕을 주려면 `table.seats-table thead th` 로 좁혀 달라.
