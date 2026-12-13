# 감사 5차 낮음 세 건 고침 (P1-fixQ)

| 항목 | 고친 것 | 파일 | 시험 |
|---|---|---|---|
| N1 | 정리 작업이 다시 시도 목록(class:authretry)의 uid 마다 class_teachers 문서를 먼저 본다. 있으면 그 사이 다시 동의한 살아 있는 계정이므로 인증 기록을 지우지 않고 목록에서만 뺀다(결과에 authKept) | lib/purge.js | tests/purge.test.js 새 시험 1개(고치기 전 실패 확인) |
| N2 | 쪽 지우기가 지울 선을 epoch 필드만 골라 읽는다. 어댑터 query 에 select(필드 이름 배열) 지원을 더했다(실제는 runQuery structuredQuery.select, 가짜는 고른 필드만 돌려줌). 질의는 여전히 같음 조건 하나라 색인 검사 시험 통과 | lib/strokes.js, lib/shared/gcp.js, tests/fakes/fake-fb.js | tests/strokes.test.js 새 시험 1개(고치기 전 실패 확인) |
| F8 남은 부분 | 학생 화면이 각자 그리기 때 mine/{sid}/pages/p{쪽} 세대 문서를 구독한다. 각자 쪽을 지운 뒤 새로 고쳐도 지금 세대 선만 보인다. 규칙은 감사 1차 때 이미 교사와 본인 읽기를 허락함 | public/lesson.js | 문법과 모듈 읽기만 확인(브라우저 미확인) |

- 전체 시험: 90개 통과(이전 88개).
- 범위 밖 메모: 지금 화면에는 교사가 학생 각자 쪽을 직접 구독해 보는 미리보기가 없다(띄우기 사본 shown 만 있음). 판서 미리보기(설계서 7-4)는 2단계 기능이라 그때 같은 세대 문서를 구독하면 된다. lib/shared/fb.js 래퍼는 인자를 그대로 넘기므로 고칠 것이 없었다.
- 커밋하지 않았다.
