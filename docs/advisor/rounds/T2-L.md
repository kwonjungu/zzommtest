# T02 작업 줄 L(C-T02-8) 자료 정리 결과

고친 파일: lib/purge.js, tests/purge.test.js. 커밋하지 않았다. lib/polls.js, lib/quiz.js, lib/quiz-gen.js 는 읽기만 했다.

## 바꾼 것
- 단계 순서를 바꿨다. 수업은 mine, **redis**, subs, doc. 반은 dm, **redis**, tree, doc. Redis 키 이름을 Firestore 문서 id 로 다시 만들어야 해서, 문서를 지우기 전에 Redis 를 먼저 지운다. 단계 기록은 이름으로 찾으므로 예전 기록에서도 이어 할 수 있다.
- 수업 정리 redis 단계: 판서 장부 둘에 더해 `class:pollcount:<lid>` 와 polls 문서 id 마다 `class:poll:<lid>:<pid>` 를 지운다.
- 반 정리 redis 단계: quizzes 아래 runs 문서마다 정답 키 `class:quiz:<rid>:<qid>:<runId>:key` 와 문항 원표 `...:q0` 부터 `q(count-1)` 을 지운다. 회차 문서에 count 가 없으면 items 길이, 그것도 없으면 100개까지 시도한다(없는 키 지우기는 안전).
- 반 색인 `class:roomkeys:<rid>` 에 등록된 키는 예전처럼 지운다(이름으로 다시 만들 수 없는 키 자리).
- 키 지우기는 `delKeys` 하나로 모았고 class: 로 시작하는 키만 100개씩 지운다. 문서 id 목록은 `listIds`(목록 읽기, 질의 아님이라 색인 필요 없음).
- 키 이름 함수 pollKey, pollCountKey, quizKeyKey, quizBallotKey 를 export 하고, 시험이 polls.js 의 voteKey, quiz.js 의 keyKey, ballotKey 와 같은지 대조한다.

## 보관 만료와 삭제 경로
| 자료 | 모듈 수명 | 수업 정리(닫힌 뒤 30일) | 반 정리(지난 학년도) | 교사 탈퇴와 1년 미사용 |
|---|---|---|---|---|
| 투표 원표 class:poll:<lid>:<pid> | 31일 | 지움 | 그 반 수업을 대기열에 넣어 지움 | 반과 수업을 대기열에 넣어 지움 |
| 문항 수 장부 class:pollcount:<lid> | 31일 | 지움 | 같음 | 같음 |
| 퀴즈 정답 키와 원표 class:quiz:<rid>:... | 40일 | 해당 없음(반 자료) | 지움 | 지움 |
| 생성 캐시 class:quizgen:<rid>:<해시> | 30일 | 해당 없음 | 반 색인에 등록돼 있을 때만 지움 | 같음 |

## 등록 방식 제안(통합 담당 합의 필요)
- **퀴즈 생성 캐시**: 키에 원문 해시가 들어가 정리 작업이 이름을 다시 만들 수 없다. lib/quiz-gen.js 가 캐시를 쓸 때(177행 부근) `redis.hset('class:roomkeys:' + rid, { [key]: 1 })` 를 함께 하면 지금 정리 작업이 그대로 지운다(시험 'T02 L: 반 정리...' 가 이 방식으로 확인). 이것이 없으면 탈퇴 뒤에도 최대 30일 남는다(수명 만료로는 사라짐).
- 투표와 퀴즈 원표는 문서 id 로 다시 만들 수 있어 등록이 필요 없다. 다만 Redis 원표를 만든 뒤 Firestore 문서 쓰기가 실패한 경우는 문서가 없어 찾을 수 없고, 수명(31일, 40일)으로만 사라진다. 이 틈까지 막으려면 polls.js 와 quiz.js 도 반 색인이나 수업 색인에 등록해야 한다.

## 시험
- tests/purge.test.js 13개 통과(새 4개: 키 이름 대조, 수업 정리의 투표 원표, 반 정리의 퀴즈 키와 원표와 등록된 캐시, 교사 1년 미사용 정리에서 퀴즈와 투표 Redis 까지).
- 전체 npm test 는 190 통과, 7 실패. 실패는 모두 다른 줄이 작업 중인 시험이다(tests/quiz.test.js 의 T02 시험 7개 가운데 다수, tests/phase2-rules 에뮬레이터 시험). purge 와 무관하다.
