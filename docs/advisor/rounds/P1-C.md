# 1단계 작업 줄 C 보고: 수업 열기, 상태, 닫기, 수업 토큰

## 만든 것
| 파일 | 내용 |
|---|---|
| lib/lessons.js | createRouter, assertLessonWritable, readLessonGate, AUTO_CLOSE_MS(3시간) |
| tests/lessons.test.js | 시험 15개 |

## 경로
| 경로 | 누가 | 하는 일 |
|---|---|---|
| POST /rooms/:rid/lessons | 반 주인 교사(auth.teacher, auth.ownRoom) | 수업 열기. status live, closeAt 은 연 시각 + 3시간. 권한 문서 access/now 의 liveLid 만 바꾸고 seats 는 그대로. 진행 중 수업이 있으면 409 lesson_live 와 그 lid. 앞 수업이 3시간을 넘겼으면 여기서 ended 로 닫고 새로 연다. 권한 문서가 없으면 {liveLid, seats:{}} 로 만든다. body.mode 는 shared 또는 mine |
| POST /lessons/:lid/state | 반 주인 교사 | page(0~199 정수), locks{draw,chat}(불리언), attention(불리언), mode(shared, mine), shownSid('' 또는 sid 형식). 트랜잭션 안에서 다시 읽어 닫힘이면 409 lesson_closed, 3시간 지났으면 그 자리에서 ended 로 닫음. 초당 10번 |
| POST /lessons/:lid/close | 반 주인 교사 | status ended, closedAt, liveLid 가 이 수업이면 비움. 이미 닫혀 있어도 200 |
| POST /lessons/:lid/teacher-token | 반 주인 교사 | 교사 수업 토큰(role teacher, lid). 분당 10번 |
| POST /lessons/:lid/token | 학생(auth.student) | 학생 수업 토큰. 자기 반 수업이고 진행 중이며 liveLid 일치, 권한 문서의 그 번호 ver 와 sid 가 출입증과 같을 때만(아니면 401 pass_revoked). until = min(closeAt, 지금+1시간). 분당 10번 |

수업 토큰 경로를 교사와 학생으로 나눴다(token, teacher-token). 한 경로에서 두 auth 를 고르는 것보다 분명하다.

## 다른 모듈이 쓸 도우미
- `assertLessonWritable(fb, lid, rid, now)`: lid 형식, 수업 있음, rid 일치(아니면 403 other_room), status live, closeAt 안 지남, 권한 문서 liveLid 일치를 확인하고 수업 문서를 돌려준다. 3시간이 지났으면 트랜잭션으로 ended(closedAt = closeAt)와 liveLid 비우기를 한 뒤 409 lesson_closed 를 던진다. 판서, 채팅, heartbeat 가 쓰기 전에 부르면 된다.
- `readLessonGate(get, lid, rid, now)`: 읽기만 하는 판정. 다른 모듈이 자기 트랜잭션 안에서 `p => tx.get(p)` 를 넘겨 부를 수 있다. {lesson, access, expired} 를 돌려주고 자동 닫기는 하지 않는다(쓰기 직전 다시 확인용).

## 시험 출력
`node --test tests/lessons.test.js` 결과 pass 15, fail 0.
시험: 열기와 권한 문서(좌석 보존), 반당 하나, 남의 반 403과 로그인 없음 401, 상태 값 검사 8가지, 닫기와 다시 닫기와 닫힌 뒤 409와 새로 열기, 가짜 시계로 3시간 직전 통과와 정각 거절(ended, closedAt=closeAt, liveLid 비움), 3시간 지난 수업에 상태 바꾸기 409, 방치된 3시간 지난 수업을 새 열기가 닫음, 다른 반과 없는 수업과 형식 틀린 lid, liveLid 불일치 409, 학생 토큰 클레임과 until(1시간, 끝나기 30분 전에는 closeAt), 학생 토큰 거절 6가지(다른 반, ver 다름, sid 다름, 출입증 없음, 3시간 지남, 손으로 닫음), 교사 토큰, 속도 제한 429와 Retry-After, 형식 틀린 rid와 lid 404.

## server.js 에 붙이는 법
```js
const lessons = require('./lib/lessons');
app.use('/api', lessons.createRouter({ fb, redis, auth, now: Date.now }));
```
라우터 안에서 express.json 과 오류 처리(ClassError 를 {error, message} 로, 429 는 Retry-After)를 한다. 다른 모듈은 `require('./lib/lessons').assertLessonWritable` 를 쓴다.

## 막힌 점과 넘길 것
- 수업 상태 ready 는 쓰지 않는다. 설계 1-3 "수업 열기 단추 한 번"에 맞춰 열면 바로 live 다. ready 가 필요하면 열기 body 로 받게 넓히면 된다.
- 교사 토큰도 진행 중 수업일 때만 준다. 닫힌 수업을 교사가 다시 보려면(30일 보관) 별도 읽기 토큰이 필요하다(줄 B 의 반 토큰이나 이후 단계).
- 권한 문서 seats 는 줄 B(rooms)가 쓰고 이 줄은 liveLid 만 update 한다. 두 줄 모두 runTransaction 안에서 읽고 쓰므로 섞여도 덮어쓰지 않는다.
- 커밋하지 않았다.
