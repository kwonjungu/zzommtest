# T1-F 판서 안정화(D-T01-3) 결과

## 고친 것
- public/draw.js: 보내기 대기열을 DOM 없는 순수 부분 `createSendQueue`, `takeBatch` 로 떼어 export 했다. 대기열 항목마다 그린 순간의 공개 범위(scope: shared 또는 mine)를 기록하고, 한 묶음에는 같은 범위의 획만 담는다. 보내는 함수는 `send(list, { scope })` 로 묶음의 범위를 받는다. 쪽과 세대는 원래도 획에 그린 순간 값으로 들어 있었고 그대로 간다. createBoard 는 `getScope` 를 받아 획이 끝나는 순간 범위를 읽는다. 범위 없는 항목은 받지 않는다. `makeSender` 도 meta.scope 를 쓰게 바꿨다(다른 곳에서 부르지 않음).
- public/lesson.js: send 가 전송 시점의 `mine` 대신 묶음의 meta.scope 로 mine 을 정한다. createBoard 에 `getScope: () => (mine ? 'mine' : 'shared')` 를 넘긴다.

## 시험(tests/board.test.js, 5개)
- 같은 범위끼리만 묶기, 섞인 대기열을 범위별로 나눠 보내기
- 전송이 끊긴 사이 모드가 mine 에서 shared 로 바뀌어도 각자 획이 함께로 가는 것 0건, 그린 쪽 유지
- 오프라인 동안 모은 획이 그린 순간의 쪽과 세대로 감
- 범위 없는 항목 거절
- 고치기 전 draw.js 로 돌리면 5개 모두 실패, 고친 뒤 5개 통과. 전체 `node --test tests/*.test.js` 95개 통과. lesson.js 모듈 읽기 확인.

## 하지 않은 것과 넘길 것
- 서버(lib/strokes.js)는 이미 요청의 mine 과 수업 모드를 견줘 다르면 409 wrong_mode 로 거절한다. 그래서 모드가 바뀐 뒤 도착한 각자 묶음은 이제 함께로 저장되지 않고 거절된다(학생 화면에는 안내 문구, 그 획은 버려짐). 버리지 않고 다시 그리게 하려면 화면 안내를 디자인팀과 정해야 한다.
- 계약의 "lesson.js 안 직접 지정 크기를 B 의 클래스로" 는 B 의 클래스가 아직 없어 하지 않았다. 바꿀 자리는 lesson.js 의 인라인 style 13곳이고, 이미 붙어 있는 클래스 이름 board-canvas, board-wrap, board-tools 를 B 가 style.css 에 정의하면 통합 담당이 인라인 값을 지우면 된다.
- 브라우저에서 실제 손가락 판서로는 돌려 보지 못했다.
