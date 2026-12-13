# T2-C 접근성 갈래 결과(C-T02-3)

고친 파일: tests/people.test.js 만(public/ui.js, consent.js, seats.js 는 기존 개선이 그대로라 손대지 않음). 커밋하지 않음.

## 기존 개선 보존 확인
- ui.js: 화면 바뀔 때 제목으로 초점, aria-live 알림, fieldError, focusView 그대로.
- consent.js: 키보드 조작과 measure 클래스 그대로.
- seats.js: role group, 끊김과 나감 글, aria-label 상태 이름, SEATS_CSS 비움 그대로.

## 새 회귀 시험 3개(tests/people.test.js 끝)
| 시험 | 기준 | 지금 |
|---|---|---|
| 좌석 끊김은 투명도 없이 점선 | `.seat--stale` 에 opacity 1 미만 금지, dashed 필수 | **실패**: style.css 262행 `opacity: .55` |
| 상태 글과 나감, 안 들어옴 칸 글자 대비 4.5:1 이상 | `.seat-state`(흰 바탕과 끊김 바탕 위), `.seat--left`, `.seat--never` 글자색을 style.css 토큰에서 풀어 계산 | **실패**: `.seat-state` 가 `--ink-48`(#7a7a7a) 라 흰 바탕 4.29. 나감과 안 들어옴 칸도 `--ink-48` 에 `--parch` 바탕이라 4.5 미만 |
| 좌석 html 에 끊김과 나감 글, 상태 이름 | seats.js 출력 검사 | 통과 |

## B 줄(style.css)에 넘길 것
1. `.seat--stale` 의 `opacity: .55` 를 지우고 굵은 점선(예: 2px dashed var(--ink-48))과 옅은 바탕(var(--parch))으로.
2. `.seat-state`, `.seat--left`, `.seat--never` 글자색을 `--ink-80`(#333, 흰 바탕 약 12.6:1) 이상으로. 흐림은 색이 아니라 글 크기와 모양으로 구분.
이 두 가지를 하면 시험 12, 13 이 통과한다. 그 전까지 `npm test` 는 이 두 시험이 실패한다(지시대로 그대로 둠).
