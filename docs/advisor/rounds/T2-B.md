# T2-B 화면 스타일(C-T02-2) 결과

고친 파일: public/style.css 만(index.html 은 고칠 것 없음). 커밋하지 않음.

## 한 일
- 끊김 칸: `opacity: .55` 를 빼고 굵은 점선(2px dashed var(--ink-48))과 옅은 바탕(var(--parch))으로 되돌림(T1-C 대비 개선 복구).
- 좌석 상태 글(.seat-state)과 나감, 안 들어옴 칸 글자색을 var(--ink-48)(대비 4.29)에서 var(--ink-80)(약 12.6)으로. C 줄 회귀 시험 2개가 이제 통과.
- 시험 파서가 규칙 뒤 같은 줄 주석을 다음 셀렉터로 읽어 .seat--stale 규칙을 못 찾던 문제: 그 두 규칙의 주석을 중괄호 안으로 옮김.
- A 요청: 코드 관리 표의 머리 바탕을 `thead th` 로만 좁힘(번호 칸 th 에는 바탕 없음). 단추 칸은 td.actions(teacher.js:199 의 옛 td.row 도 같은 규칙으로 함께 받음).
- 과제 화면 클래스 15개 정의: tasks, tasks.kid, task, task.open, task-new, task-list, task-head, task-body, task-text, task-subs, task-sub, task-sub-head, task-feedback, task-state, task-thumb, 그리고 btn.primary, btn.big.
- 투표 화면 클래스 23개 정의: poll-list, poll-item, poll-new, poll-optbox, poll-actions, poll-live, poll-kind, poll-q, poll-note, poll-choices, poll-choice(선택 상태는 aria-pressed 굵은 테두리), poll-short, poll-input, poll-send, poll-err(⚠ 표시와 굵기), poll-ans, poll-result, poll-total, poll-bar(한 줄 격자), poll-opt, poll-track, poll-fill, poll-anslist.
- 기준: 학생이 누르는 것(poll-choice, poll-input, poll-send, tasks.kid 단추, btn.big)은 56px 와 20px, 그림자와 그러데이션 없음, 파랑은 누르는 단추에만(결과 막대는 잉크색), 상태는 글과 모양으로.

## 확인
- public/*.js 가 쓰는 클래스 106개 가운데 style.css 에 없는 것 0개(정적 검사 스크립트로 확인).
- node --test tests/people.test.js: 14개 모두 통과.
- 전체 node --test tests/*.test.js: 186 통과, 2 실패. 실패 둘은 polls(다른 반 내 답 조회)와 purge(T02 L 퀴즈 키 정리)로 J, L 줄이 지금 고치는 중인 시험이다(내 파일과 무관).
- 브라우저로 화면을 직접 보지는 못했다.
