# 1단계 작업 줄 E 보고: 접속 신호, 손들기, 좌석표

## 만든 것
| 파일 | 내용 |
|---|---|
| lib/people.js | `createRouter({fb, redis, auth, now, lessonGuard})`. POST /lessons/:lid/heartbeat(학생, 분당 6번, 본문 {page, hidden, leaving}, sendBeacon 용으로 본문 pass 를 X-Class-Pass 헤더로 옮김), POST /lessons/:lid/hand(본문 {up}, hands/{sid} 쓰기와 지우기, 분당 20번). people/{no} 문서 {no, sid, seenAt, left, hidden, page, at}. 429 에 Retry-After. 수업 확인은 주입한 lessonGuard(lid, student), 없으면 기본 guard(수업 문서의 rid 일치, status live, closeAt 전) |
| public/seats.js | 화면 모듈. `seatStates`(구독 결과를 칸 상태로, 순수), `seatSummary`(접속자 수는 화면이 셈, 안 들어온 번호 목록), `seatsHtml`(순수 문자열, 이스케이프), `SEATS_CSS`, `renderSeats(container, input)`, 학생용 `startHeartbeat({send, beaconUrl, pass, getPage})`(60초 주기, 이탈과 복귀 5초 묶음, 보내기 사이 최소 10초로 분당 6번 안, pagehide 때 sendBeacon 나가기) |
| tests/people.test.js | 시험 10개 |
| scripts/sim30.js | 30명 40분 흉내 |

좌석표 표시(설계 7-4, 11-1): 접속은 그대로, 90초 넘게 소식 없으면 옅게와 점선, 나감과 안 들어옴은 회색 바탕에 번호만. 살필 학생(이탈, 교사와 다른 쪽, 손들기 차례)만 붉은 점 #E5484D 하나와 짧은 글. 그림자 없음, 칸 모서리 18px, 누르면 0.95배. 손들기 차례는 들어온 순서로 "손 1", "손 2".

## 시험 결과
`node --test tests/people.test.js`: pass 10, fail 0.
- heartbeat 가 people 을 씀, 나가기는 left 와 seenAt 0
- 분당 6번 넘으면 429 와 Retry-After, 다른 학생은 따로, 다음 분에 풀림
- 다른 반 수업 403, 닫힌 수업 409, 자동 닫기 시각 지나면 409 lesson_closed 이고 문서 안 생김
- 출입증 없으면 401, 잘못된 수업 id 404, 본문 pass 가 헤더로 옮겨짐
- 손들기와 내리기, 주입한 lessonGuard 사용
- 화면: 상태 계산(접속, 끊김, 나감, 안 들어옴, 살필 표시), 이스케이프, CSS 에 그림자 없음, heartbeat 가 이탈과 복귀를 20번 해도 첫 1분 6번 이하, 나가기 beacon

## 30명 흉내(scripts/sim30.js, 가짜 저장소)
학생 30명, 40분, 학생당 이탈 2번, 손들기 1번:
- 서버 호출 1,410번(모두 200, 429 없음)
- Firestore 호출 2,820번(요청마다 수업 확인 읽기 1, 쓰기 1)
- Redis 명령 1,410번(속도 장부만. 실제 auth.student 의 출입증 확인 명령은 빠져 있어 운영은 더 많음)
- 교사 화면 people 구독 읽기 약 1,350건(교사 1명)
설계 8장 어림(heartbeat 1,300)과 같은 크기. 실제 지연은 재지 않았다(운영 시험에서).

## server.js 에 붙이는 법
```js
const people = require('./lib/people');
app.use('/api', people.createRouter({ fb, redis, auth, now, lessonGuard: lessons.guard /* 줄 C 가 내면 */ }));
```
- 이 라우터는 자기 express.json(16kb)을 쓴다. 본문 pass 옮기기가 auth.student 보다 앞에 있어야 하므로 이 순서를 바꾸지 말 것.
- lessonGuard 를 줄 C 와 맞추면 수업 확인 규칙이 한 곳이 된다. 기본 guard 는 수업 문서 읽기 1건을 쓴다.

## 막힌 점과 넘길 것
- 실제 auth.student(줄 B)가 X-Class-Pass 헤더를 읽는다는 계약을 믿었다. sendBeacon 은 헤더를 못 붙여 본문 pass 를 헤더로 옮긴다.
- 쓰기마다 수업 문서를 읽는다(요청당 읽기 1). 줄여야 하면 수업 상태를 짧게(예: 10초) 메모리에 두는 guard 를 줄 C 에서 줄 수 있다.
- people 문서에 sid 가 들어 있다. 규칙(줄 G)에서 people 은 교사만 읽게 해야 한다(설계 6장과 같음).
- 커밋하지 않았다.
