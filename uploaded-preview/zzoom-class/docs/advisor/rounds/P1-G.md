# 1단계 작업 줄 G 보고: 규칙, 합본, Storage 수정안, 정리 작업

커밋, 푸시, 배포, 규칙 게시는 하지 않았다. 다른 줄 파일은 건드리지 않았다.

## 만든 것

| 파일 | 내용 |
|---|---|
| rules/firestore.class.rules | class_ 블록만. 학생의 모든 읽기는 권한 문서 class_rooms/{rid}/access/now 를 get() 한 번으로 견줌(좌석 ver 와 sid, 수업은 liveLid). 경로별 읽는 사람은 설계서 6장과 7-6(퀴즈) 그대로. 교사는 role teacher 토큰(반 주인 확인은 서버가 발급 때). class_teachers/{uid} 는 구글 세션 본인만 get |
| rules/merge.js | AIroom firestore.zzoom.rules 의 documents 끝에 class 블록을 표시와 함께 넣은 합본을 rules/out/firestore.zzoom.merged.rules 에 씀. class 블록을 빼면 원본과 한 글자도 다르지 않은지(1,480자 그대로), 중괄호 균형, 두 블록 존재를 확인하고 아니면 쓰지 않음 |
| rules/check.js | 합본을 Firebase Rules API projects.test 로 **게시 없이** 컴파일하고 44개 시험(권한 문서 get 은 functionMocks). 쭘 회귀 2개 포함 |
| rules/storage.class.patch.md | storage.rules 의 notZz 에 `top != 'class'` 한 줄 더하기(지금은 백암이 출입증으로 class/ 를 읽고 쓸 수 있음), class/ 는 1단계 동안 모두 막는 블록, 게시와 되돌리기 절차 |
| lib/purge.js | createPurge({fb, redis, now}) → run, purgeLesson, purgeRoom, enqueue. 수업은 closeAt 뒤 30일, 반은 지금 학년도(3월 1일 KST)보다 앞서 만든 것. 수업 아래 people, strokes, shown, chat, polls, hands, pages, quiz 와 mine/{sid}/strokes, 반 아래 access, seats, notices/reads, tasks/subs, quizzes/runs/students, dm/{sid}/msgs. 단계와 sid 위치를 class:purge:stage:<id> 에 "단계\|sid" 로 남겨 이어 함. 수업을 반보다 먼저 지움. class_ 밖 경로와 잘못된 id 는 오류 |
| tests/purge.test.js | 6개: 학년도 계산, 30일 수업 중첩 삭제(옛 sid 포함)와 최근 수업, 그림 과제, 쭘 자료와 쭘 키 보존, 시간 상한 뒤 이어 하기, 되풀이 안전, 지난 학년도 반 전체와 그 반 수업 삭제, class_ 밖 거절 |
| tests/rules.test.md | 규칙 시험표 44개와 실제 DB 로만 볼 것 5개(L01~L05: 구독 중 퇴장과 닫기 때 끊기는지, 재평가 과금 실측) |

## 시험 결과
- `node --test tests/purge.test.js`: pass 6, fail 0
- `node rules/merge.js`: 합본 작성, 쭘 부분 보존 확인 같음(원본 1,480자), 합본 6,744자
- `node rules/check.js`: 44개 가운데 실패 0, 컴파일 오류 없음(퇴장 뒤 공개 판서와 채팅 거절 R25, R26, 손으로 닫은 뒤 거절 R22, R23, 자동 닫기 R27, 남의 mine R31, people R33, 권한 문서 직접 읽기 R05, R06, 쭘 회귀 R43, R44 포함)

## 실행자가 합칠 때 할 일
1. **lib/shared/redis.js 의 K 에 두 키 추가**(공통 파일이라 내가 고치지 않음): `purgeStage: id => 'class:purge:stage:' + id`, `roomKeys: rid => 'class:roomkeys:' + rid`. 지금은 lib/purge.js 안 stageKey, roomKeysKey 가 같은 문자열을 만든다. 옮기면 purge.js 의 두 함수를 K 로 바꾼다.
2. **다른 줄에 바라는 것**(정리 작업이 sid 와 Redis 키를 놓치지 않게):
   - 줄 B(rooms): 학생 코드 색인 키(class:code:<hmac>)를 만들 때 `class:roomkeys:<rid>` 해시에 그 키 이름을 함께 넣는다(코드 원문 없이는 키 이름을 다시 만들 수 없음). dm 을 쓰면 부모 문서 dm/{sid} 를 {no} 와 함께 만든다. 번호를 넘길 때 옛 sid 를 반 문서 sids 배열에 더한다.
   - 줄 D(strokes): 각자 그리기 첫 획 때 부모 문서 mine/{sid} 를 {no} 와 함께 만들거나, 수업 문서 sids 배열에 sid 를 더한다.
   - 줄 C(lessons): 수업 문서에 closeAt(연 시각+3시간)과 rid 를 꼭 둔다(정리 작업이 closeAt 으로 찾음).
3. **server.js**: `POST /api/maintenance/purge`(Vercel cron 헤더 또는 CRON_SECRET 확인) 에서 `createPurge({fb, redis}).run({budgetMs: 50000})`. vercel.json crons 에 하루 1번(기존 쭘과 같은 0 18 * * *).
4. **.gitignore 에 rules/out/** 추가(합본은 만들 때마다 다시 생김).
5. 게시는 사용자 승인 뒤: Firestore 는 rules/out 합본을 zzoom DB 에만, Storage 는 patch.md 대로. 게시 직전 `node rules/merge.js && node rules/check.js` 를 다시 돌린다.

## 막힌 점과 남은 것
- 구독 중 퇴장과 닫기 때 실제로 끊기는지(L01, L02)는 Rules API 로 볼 수 없어 실제 DB 시험이 필요하다.
- Rules API 시험은 운영 프로젝트(airoom-ebce3)의 test 엔드포인트를 썼다. 규칙을 바꾸거나 게시하지 않는다.
- 교사 토큰에는 tver 같은 교사 쪽 무효화 값이 없다. 교사 탈퇴나 반 넘기기 뒤에도 교사 토큰은 until(최대 1시간)까지 읽힌다. 필요하면 권한 문서에 tver 를 두는 안(02-laneB)으로 넓힐 수 있다.
