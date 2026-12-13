# T1 줄 J — 질문, 설문, 투표

## 만든 것
| 파일 | 내용 |
|---|---|
| lib/polls.js | 라우터(createRouter({fb, redis, auth, now, lessonGuard})). 교사 문항 만들기, 학생 답하기, 학생 내 답, 교사 집계, 마감, 결과 공개 |
| public/polls.js | 화면 모듈. mountTeacherPolls(el, ctx), mountStudentPoll(el, ctx, pid, poll), resultHtml(poll). 서버 호출과 구독은 바깥이 ctx.call 로 넣는다 |
| tests/polls.test.js | 시험 9개 |

## 규칙(설계 7-2와 계약)
- 종류: 선택형(보기 2~6개, 보기 40자), OX, 짧은 답(30자). 질문 80자. 한 수업에 문항 50개까지.
- 원표는 Redis `class:poll:<lid>:<pid>` 해시에만 둔다(`#status`, `#kind`, `#n`, `v:<sid>` 답, `c:<i>` 보기별 수). 수명 31일. 수업당 문항 수 장부 `class:pollcount:<lid>`.
- 한 표는 Lua 하나로 원자 처리: 닫혔으면 거절, 이미 냈으면 거절(첫 답만, 바꾸기 없음), 아니면 적고 보기 수를 올린다.
- 학생 답하기 응답은 `{ok, accepted}` 뿐이다. 집계, 정오, 다른 학생 답을 담지 않는다.
- 문항 문서(class_lessons/{lid}/polls/{pid})에는 문제, 보기, 상태만 있고, **교사가 공개할 때 처음으로** result(total, counts, 짧은 답은 같은 글 묶음과 수)를 적는다. sid 나 번호는 문서에 넣지 않는다.
- 교사 집계(공개 전)는 Redis 에서 읽어 교사 응답으로만 준다. Firestore 에 쓰지 않으므로 학생은 읽을 수 없다.
- 학생 쓰기는 lessonGuard(= lessons.assertLessonWritable) 로 다른 반, 닫힌 수업, 3시간 자동 닫기를 거절한다. 교사 쓰기는 반 주인과 동의 판 번호(assertConsent)를 본다.
- 속도: 학생 답 분당 20번, 교사 만들기 분당 20번(429 와 Retry-After).
- 질의는 쓰지 않는다(색인 문제 없음).

## 시험(node --test tests/polls.test.js: pass 9, fail 0 / 전체 pass 104, fail 0)
선택형 첫 답만과 공개 전 문서에 집계 없음, 공개 때 집계 기록과 마감, 마감만 하면 숨김, 짧은 답 30자와 묶음과 sid 미기록, 잘못된 입력 400, 남의 반 교사와 동의 판 403, 다른 반 학생 거절(403 other_room), 자동 닫기 뒤 거절, 분당 상한 429.

## 붙이는 법(통합 담당)
- server.js 의 mountApi 라우터 목록에 `'./lib/polls'` 를 더한다. deps 의 lessonGuard 를 그대로 쓴다.
- public/api.js 에 교사 GET 과 학생 GET/POST 범용 호출이 없다. ctx.call 을 만들 때 교사는 tcall(method, path, body), 학생은 출입증 헤더를 붙이는 scall 을 넘겨라(필요하면 api.js 에 `teacherGet`, `studentCall` 을 더한다).
- lesson.js 는 class_lessons/{lid}/polls 를 구독해 교사 화면에서는 mountTeacherPolls(...).update(목록), 학생 화면에서는 문항마다 mountStudentPoll(...)(갱신은 .update(doc)).
- 규칙: 이미 rules/firestore.class.rules 의 수업 하위 모음 목록에 polls 가 있어(교사와 그 반 학생 읽기, 권한 문서 검사) **바꿀 것 없음**. 문서에 정답이나 sid 가 없어 학생 읽기를 열어도 된다.
- 정리 작업: lib/purge.js 가 수업을 지울 때 polls 하위 모음은 이미 지운다(LESSON_SUBS). Redis `class:poll:<lid>:*` 와 `class:pollcount:<lid>` 는 31일 수명으로 저절로 사라지지만, 즉시 지우려면 purge 의 redis 단계에 문항 id 목록(폴 문서 id)으로 지우는 줄을 더하라.
- 스타일: poll-* 클래스를 쓴다. 디자인팀 B 가 style.css 에 정하도록 넘긴다(학생 단추 56px, 글씨 20px).

## 막힌 점
없음. 화면 모듈은 브라우저에서 돌려 보지 못했고, 모듈 읽기와 resultHtml 출력만 확인했다.
