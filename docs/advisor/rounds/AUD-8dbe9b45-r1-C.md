판정: FAIL
후보: 8dbe9b45efcc1eae

# C 저장소와 데이터 무결성 감사 (2일차 1회차)

- 기준 커밋 3b5612d, 바뀐 파일 0개. `node .claude/skills/class-audit/scripts/candidate.js` 로 후보 id 8dbe9b45efcc1eae 를 확인했다(지금 작업 나무가 곧 3b5612d).
- 대상: lib/plan.js(과목 탭, 빈 칠판, 차례, 빼기), lib/materials.js(지난 수업 문서 목록과 사본), lib/polls.js(활동 결과, 준비한 질문 내기), lib/quiz.js(e9bba32 수정분: 차지 만료, 원표 기준 마감, 결과 묶음 트랜잭션, 퀴즈와 회차 수 상한), lib/tasks.js(그림 크기 셈법), lib/purge.js(새 경로).
- 재현 스크립트는 격리 폴더 `C:/Users/권준구/AppData/Local/Temp/claude/s/979546733521/scratchpad/audit-8dbe9b45-r1/C/` 에 있다. `before/` 는 `git archive e9bba32^`, `after/` 는 `git archive HEAD` 의 lib 와 tests/fakes 사본이고, 스크립트는 `REPO=<사본> NODE_PATH=<저장소 node_modules> node rN.js` 로 돌렸다. 저장소 파일은 고치지 않았다.
- 기존 시험: `npm test`(node --test tests/*.test.js) 291개 통과, 실패 0.
- 독자 검토를 마친 뒤 앞선 C 보고서(AUD-b554cea8-r1-C.md)와 대조했다.

## 확인한 것(문제없음)

1. 색인: 새 질의는 materials.js:177~178 의 `owner ==`, `rid ==`(select closeAt) 두 개로 모두 같음 조건 하나다. plan, polls 활동 결과는 목록(list)만 쓴다. tests/indexes.test.js 가 lib 전체 `.query(` 를 훑어 통과한다.
2. 트랜잭션 읽기 먼저: plan 편집(115~195)은 수업 확인, 순서, 자산 또는 초안을 모두 읽은 뒤 set 한 번. 단계 진행(210~241)도 읽기 뒤 update 한 번. quiz 의 퀴즈 만들기(반 문서 읽고 quizCount 와 퀴즈 쓰기 2건), 회차 만들기(2건), mergeResults(20건 읽고 20건 쓰기, quiz.js:162~174), 넘기기 commit(회차와 실시간 문서 읽고 2건), 마감 차지 모두 읽기 뒤 쓰기이고 500건 아래다.
3. 값 형식과 크기: 순서 문서는 항목 400개 상한(항목 하나 150바이트 안팎, 60KB 안), 탭 12개. 항목 값에 undefined 가 들어가지 않는다(name 은 빈 칠판에만, tab 은 검사한 문자열). 활동 결과는 Firestore 에 쓰지 않는다. tasks 그림 크기는 이제 Firestore 셈법(storedBytes, 숫자 8바이트)으로 1,000,000 이하를 받아 1 MiB 안에 이름과 피드백 몫을 남긴다(시험 C4 통과).
4. Upstash 반환 형식: 활동 결과는 원표 값 'a:' 접두를 unval 로 떼고, 판서 장부 값은 Number 로 받는다. quiz 의 '#closed' 는 Lua 안에서만 본다.
5. 앞선 C 결함 고침 확인(고치기 전과 뒤를 같은 스크립트로):
   - C1 각자 풀기 접수 뒤 저장 실패: `r1-self-lost.js` before 는 `answers: {} score: 0`, after 는 `answers: {"0":{"a":"1","ok":true,...}} score: 1`. closeAndReveal 이 원표를 읽어 채운다.
   - C2 실시간 늦은 답: `r2-live-late.js` before 는 늦은 답이 200 accepted 인데 결과 null, after 는 409 closed 로 거절되고 원표에도 남지 않는다('#closed').
   - C3 넘기기 표시가 남음: `r3-advancing-stuck.js` before 는 복구 뒤에도 409 만, after 는 첫 재시도 200. 함수가 죽어 catch 도 못 도는 경우는 `r6-claim.js` 로 따로 확인했다: 죽은 차지 10초 뒤 409, 35초 뒤 200 이고 실시간 문서와 회차 idx 가 함께 1 이 된다. 각자 풀기 마감 차지(finishing)도 만료 뒤 다시 차지해 정답 공개와 원표 기반 채점이 끝난다.
   - C4 그림 크기: tests/tasks.test.js 의 C4 시험 통과.
   - 앞선 낮음 L1(공개와 다음 겹침)은 회차 idx 와 실시간 문서를 한 트랜잭션으로 바꾸면서 창이 닫혔다(공개는 아직 옛 idx 를 보고 already 로 끝남). L4 는 'a:' 접두로 고쳐졌다.
6. 정리 작업의 새 경로: `r5-copy.js` 뒷부분에서 사본을 만든 수업에 과목 탭과 준비한 질문을 넣은 뒤 purgeLesson 을 돌리면 plan, drafts, assets/meta 와 사본 문서, Storage `class/{rid}/{lid}/` 의 사본 파일이 모두 지워진다(남은 문서 [], 남은 파일 0). 사본 파일은 늘 지금 수업 경로(lesson.rid, lid)에 쓰므로 수업 정리와 반 정리 접두사 안에 든다. 새 Redis 키는 속도 제한(library, activity, 수명 있음)뿐이다. quizCount 는 반 문서, runCount 는 퀴즈 문서 필드라 그 문서와 함께 지워진다.
7. 순서 편집 경합: 판 번호(baseVer) 비교와 항목 id 기준 자리(after)로 늦은 편집을 막고, 지금 보여 주는 항목이나 그 과목 탭은 빼거나 닫지 못한다. 학생 쪽 그림은 순서에서 빠진 pageNo 를 404 로 돌려준다.

## 결함

### M1. 중간: 준비한 질문 내기의 '내는 중' 표시에 만료가 없어, 문항 쓰기와 표시 풀기가 함께 실패하면 그 질문을 영영 못 낸다(수업 중 질문 불가)

- 위치: lib/polls.js:133~139(publishing 이 있으면 차지 실패, 시각을 보지 않음), 147~148(실패 때 풀기를 `.catch(() => {})` 로 한 번만), 231(publishing 이면 고치기와 지우기도 거절). lib/plan.js:254~256(같은 단계 재요청이 'publishing' 이면 200 pending 으로 답함).
- 실패 장면: 교사가 순서의 질문 단계로 넘긴다. publishDraft 가 publishing 을 적은 뒤 문항 문서 쓰기가 Firestore 일시 장애로 실패하고, 이어서 publishing 풀기 update 도 실패한다(또는 그 사이 함수가 시간 초과로 죽는다). 장애가 끝난 뒤 교사가 같은 단계를 다시 누르면 plan 이 200 `pending: true` 를 돌려줘 화면은 성공처럼 보이지만 학생에게 질문이 끝내 뜨지 않는다. 다른 단계에 갔다 돌아오면 502, 바로 내기는 409 publishing, 초안 고치기와 지우기는 already_published 다. 같은 모양의 실시간 퀴즈 넘기기 표시는 앞선 감사 C3(중간)로 고쳐 CLAIM_MS 만료를 넣었는데 이 길은 빠졌다.
- 재현: `node r7-publishing-stuck.js`
  ```
  질문 단계(장애 중) 502 publish_failed
  draft publishing 1797206400000
  1분 뒤 다시 누름 200 {"...","step":{"kind":"question","pid":""},"stepVer":1,"pending":true}
  2분 뒤 다시 누름 200 {... "pending":true}
  3분 뒤 다시 누름 200 {... "pending":true}
  1시간 뒤 바로 내기 publishing
  고치기 already_published
  지우기 already_published
  ```
- 고칠 방법: quiz 와 같이 차지 시각을 비교한다. 133~139 에서 `d.publishing` 이 CLAIM_MS(30초)보다 오래됐으면 다시 차지하고, 231 의 고치기와 지우기 거절도 오래된 publishing 은 막지 않는다. 다시 차지해 내면 장부 수(pollcount)만 하나 더 오르고 앞서 열린 원표는 문서 없이 수명으로 사라지므로 자료가 틀어지지 않는다. 시험: 위 장면을 tests/polls.test.js 또는 tests/plan.test.js 에 넣는다. 담당 질문과 올리기 팀(polls), 다음 회차 전.

## 낮음

- L1. 지난 수업 문서 사본이 중간에 실패하면 정리 뒤에도 사본 파일이 계속 쓰인다(materials.js:207~221). 한 일꾼이 no_file 로 던지면 Promise.all 이 바로 거절되어 catch 가 자산 문서를 지우고 접두사를 비우지만, 나머지 15개 일꾼은 남은 쪽을 끝까지 복사한다. `r5-copy.js`(40쪽 원본에서 3쪽만 없음, 복사 하나 5ms 지연): 응답 404 직후 새 수업 파일 11개, 0.5초 뒤 75개, 자산 문서는 meta 뿐. 시험(tests/materials.test.js '흔적을 남기지 않는다')은 2쪽이라 일꾼이 남지 않아 통과한다. 수업 정리(30일)가 그 접두사를 지우므로 자료 손실은 없고 저장 공간만 잠시 샌다. 고칠 방법: 실패 표시를 두어 일꾼이 jobs.shift 전에 멈추게 하고, `await Promise.allSettled` 로 모두 끝난 뒤 removePrefix. 담당 주 실행자(materials), 다음 회차.
- L2. 수업 쪽 상한 몫이 돌아오지 않는다. plan 의 remove_asset, remove_items, remove_tab 은 assets/meta 의 pages 를 줄이지 않고, 정리 작업의 멈춘 업로드 지우기(purge.js:267~273)와 사본 실패가 아닌 함수 시간 초과로 남은 uploading 사본도 meta 를 되돌리지 않는다. pageNo 도 질문과 빈 칠판, 다시 넣기마다 새로 쓰여 200 을 함께 나눈다. 큰 문서를 뺐다 다시 넣으면 같은 수업에서 too_many_pages 나 page_limit 를 일찍 만난다. 자료 손실은 아니고 새 수업을 열면 풀린다. 담당 주 실행자, 화면 안내와 함께 다음 회차.
- L3. 문항 무효(quiz.js:378~394)는 여전히 트랜잭션 없이 voided 를 읽고 쓰고 점수를 update 로 덮는다(앞선 L2 그대로). 동시 무효 하나가 사라지거나 진행 중 학생 제출 트랜잭션이 옛 voided 로 계산한 점수로 덮을 수 있다. 다시 누르면 고쳐진다. 담당 퀴즈 서버 팀.
- L4. quiz 원표 해시는 아직 hset 과 expire 두 번으로 만든다(quiz.js:239~241, 넘기기의 hset 과 expire). 앞선 L5 의 투표 쪽은 Lua 로 고쳐졌으나 퀴즈 쪽은 남았다. expire 만 실패하고 회차 문서도 못 쓰면 수명 없는 class: 키가 남는다. 담당 퀴즈 서버 팀.
- L5. 사본 길은 최대 200쪽에 그림과 미리보기 400번의 GCS copyTo 를 16개씩 부른다. vercel.json 에 maxDuration 이 없어 실제 함수 상한 안에 끝나는지는 실측하지 못했다(아래 미검증). 끊기면 자산이 uploading 으로 남고 하루 뒤 정리되지만 L2 처럼 몫은 돌아오지 않는다.

## 미검증

- 실제 Firestore 와 Upstash, GCS 에서의 실행(운영 자격 증명 사용 금지). 가짜 fb 는 트랜잭션을 한 줄로 세워 돌리므로 순서 편집과 단계 진행이 겹칠 때의 실제 잠금 충돌과 ABORTED 다시 시도는 코드 근거로만 판정했다.
- Vercel 함수 실제 시간 상한과 200쪽 사본 소요 시간(L5).
- GCS copyTo 가 이 버킷(위치, 저장 등급)에서 한 번에 끝나는지. 1 MiB 이하 같은 버킷 사본은 공식 문서상 한 번에 끝나는 경우지만 실측하지 않았다.
