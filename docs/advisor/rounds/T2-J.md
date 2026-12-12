# T02 작업 줄 J(투표) 결과 — C-T02-6

판정 근거: docs/advisor/rounds/T02-advisor.md D-T02-3. 고친 파일: lib/polls.js, public/polls.js, tests/polls.test.js. 커밋하지 않았다.

## 고친 것

| 결함 | 고친 곳 | 고친 방법 |
|---|---|---|
| 닫힌 수업에서 내 답 조회가 200 으로 열림(자동 닫기와 손으로 닫기 모두) | lib/polls.js `GET /lessons/:lid/polls/:pid/mine` | 답하기와 같은 수업 확인(lessonGuard, 기본 assertLessonWritable)을 거친다. 닫힌 수업은 409 lesson_closed, 다른 반 수업은 403 other_room. 조회에도 분당 20회 제한 |
| 원표가 31일 수명으로 사라진 뒤 마감이나 공개를 누르면 HSET 이 수명 없는 키를 새로 만들어 영원히 남음 | lib/polls.js `closeVotes` | 원표를 닫을 때마다 수명(31일)을 다시 건다. Redis 오류는 503 |
| 화면 재진입 때 같은 요소에 처리기가 겹쳐 한 번 눌러도 답 요청이 여러 번 감 | public/polls.js `claim` | 요소마다 앞 붙임을 떼어 낸다(AbortController). mountStudentPoll, mountTeacherPolls 모두 `destroy()` 를 돌려준다. 떼어 낸 뒤 늦게 온 응답은 그리지 않는다 |
| 보내는 중이나 이미 낸 뒤 다시 누르면 요청이 또 감 | public/polls.js `send` | 보내는 중, 이미 냄, 떼어 냄이면 보내지 않는다. 교사 화면도 요청 하나가 끝날 때까지 다른 단추 요청을 막는다 |

## 시험(tests/polls.test.js, 16개 통과)

새로 더한 7개 가운데 4개는 고치기 전 코드에서 실패하는 것을 확인했다(닫힌 수업 내 답 조회, 만료 뒤 마감 수명, 화면 재진입 두 가지).

| 시험 | 확인한 것 |
|---|---|
| 닫힌 수업에서 내 답 조회 거절 | 3시간 자동 닫기 뒤 409 lesson_closed, 권한 문서 liveLid 를 비운 손으로 닫기 상태도 409 |
| 다른 반 학생 내 답 조회 | 403 other_room |
| 번호 양도 | 새 sid 는 앞 학생 답을 보지 못하고(answered false) 자기 첫 답을 낸다. 원표에 두 sid 가 따로 남는다 |
| 마감과 공개 경합 | 공개 뒤 늦게 도착한 답(문서 검사는 지난 상태)은 Lua 에서 poll_closed 로 거절, 공개 집계는 바뀌지 않음 |
| 만료 뒤 마감과 공개 | 원표 키에 수명이 다시 걸림 |
| 화면 재진입 두 가지 | destroy 뒤 다시 붙이거나 destroy 없이 다시 붙여도 한 번 누르면 요청 한 번, 보내는 중 또 눌러도 한 번 |

퇴장 학생의 옛 출입증 거절은 auth.student(lib/auth.js 의 ver 와 sid 검사) 몫이라 가짜 auth 를 쓰는 이 시험에서는 다루지 않았다(tests/server.test.js 와 rooms 시험이 덮음).

## 전체 시험
`npm test`: 189 통과, 8 실패. 실패 8개는 모두 tests/quiz.test.js 의 'T02:' 시험(퀴즈팀이 고치기 전 실패로 먼저 넣은 것으로 보임)이고 투표와 무관하다. tests/indexes.test.js 와 tests/public-syntax.test.js 는 통과(투표 질의는 색인 없이 돈다).

## 남은 것
- 화면 연결(lesson.js 가 polls 구독 결과를 넘기고 화면을 떠날 때 destroy 부르기)은 F 와 통합 담당 몫.
- poll-* 화면 모양은 B 몫(style.css).
