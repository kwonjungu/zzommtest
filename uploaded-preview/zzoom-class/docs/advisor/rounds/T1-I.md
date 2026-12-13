# T1 줄 I: 과제와 피드백 — 실행 보고

기준: TEAMS-CONTRACT.md 줄 I, 설계서 7-3, 6장(tasks, subs/{sid}), 5-3(권한 문서 ver, sid). 커밋하지 않았다.

## 만든 파일
| 파일 | 내용 |
|---|---|
| lib/tasks.js | 과제 라우터. 교사: 만들기, 고치기(제목, 설명, 마감, 다시 내기 허용, 닫기), 피드백(댓글과 칭찬 도장 셋), 학생별 다시 내기 허용과 막기. 학생: 글 또는 그림 제출 |
| public/tasks.js | 화면 모듈. mountTeacherTasks(el, {rid}), mountStudentTasks(el, {rid, sid, drawing}). Firestore 구독으로 읽고 /api 로 쓴다. 그림 제출은 작은 SVG 미리보기 |
| tests/tasks.test.js | 시험 8개 |

## API
| 경로 | 누가 | 하는 일 |
|---|---|---|
| POST /rooms/:rid/tasks | 반 주인 교사(동의 확인) | {title, body, kind:'text'\|'drawing', dueAt(0 이면 없음), allowResubmit}. 반 문서 taskCount 를 트랜잭션으로 올림(반마다 200개) |
| PATCH /rooms/:rid/tasks/:tid | 반 주인 교사 | {title, body, dueAt, allowResubmit, status:'open'\|'closed'}. 제출 형식(kind)은 못 바꿈 |
| POST /rooms/:rid/tasks/:tid/subs/:sid/feedback | 반 주인 교사 | {comment(300자), stamp:'great'\|'good'\|'try'\|''}. 제출이 있어야 함 |
| POST /rooms/:rid/tasks/:tid/subs/:sid/redo | 반 주인 교사 | {allow}. 그 학생 한 번 다시 내기. 제출하면 다시 닫힘 |
| POST /rooms/:rid/tasks/:tid/submit | 학생(X-Class-Pass) | 글 {text(2000자)}, 그림 {drawing:{lid, page}}. 분당 10번 |

## 정한 것
- 제출 문서 class_rooms/{rid}/tasks/{tid}/subs/{sid} = {sid, no, ver, kind, text, drawing, submittedAt, firstAt, count, redo, feedback}. 다시 내도 교사 피드백은 남긴다.
- 그림 제출: 그 수업이 같은 반인지 보고, mine/{sid}/pages/p{쪽} 의 지금 세대만 골라 사본으로 넣는다. 질의는 같음 조건 하나(page)이고 세대 거르기와 시각 정렬은 코드에서 한다(tests/indexes.test.js 통과). 사본에는 그림 값만 두고 누가, 언제는 뺀다. 300획, 900KB 를 넘으면 413. 수업이 닫혔어도 판서가 남아 있으면 낼 수 있다(수업 뒤 숙제로 내는 경우).
- 제출 트랜잭션 안에서 권한 문서를 다시 읽어 ver 와 sid 를 견준다. 그래서 auth 를 지나 들어온 요청도 퇴장, 코드 새로 뽑기, 번호 넘기기와 겹치면 그 자리에서 거절된다.
- 교사 경로는 auth.ownRoom 에 더해 lessons.assertConsent(동의 판 번호)와 분당 60번 제한을 건다.
- 사진 제출은 만들지 않았다(보류, D-01-5).

## 시험(node --test tests/tasks.test.js: 8개 통과, 전체 120개 통과)
1. 교사 만들기: 다른 교사 403, 빈 제목, 사진 형식 거절, 동의 판 다르면 403 consent_required
2. 글 제출 한 번, 교사가 학생별 다시 내기 허용 뒤 한 번만, 과제 전체 허용
3. 마감 뒤와 닫힌 과제 제출 거절, 제출 형식 변경 거절
4. **다른 학생 제출 접근 막힘**: 3번과 4번 제출이 서로 덮지 않음, 다른 반 학생 403, 학생은 피드백 경로 401, 다른 반 교사 403
5. **수업 판서를 지워도 제출 사본 남음**: 옛 세대, 다른 쪽, 다른 학생 판서는 빠지고 지금 세대만, 그린 순서대로, 수업 문서와 판서를 모두 지운 뒤에도 사본 그대로. 다른 반 수업 판서는 못 냄
6. 그림 상한 413
7. **퇴장과 번호 넘기기 뒤 옛 제출**: 퇴장(ver 올림) 뒤 옛 출입증 401, 번호 넘기기 뒤 옛 sid 로 위장해도 401, 새 학생은 새 sid 문서에 처음 제출로 들어가고 앞 학생 제출은 그대로
8. 제출 분당 10번 제한

## Firestore 규칙
이미 게시된 rules/firestore.class.rules 에 tasks(교사, 반 학생 읽기)와 subs/{sid}(교사, clMe(sid) 읽기)가 있어 새 블록은 필요 없다. 정리 작업도 ROOM_TREE 의 tasks.subs 로 이미 지운다. 확인할 점만 적는다.
- 학생 과제 목록 구독은 orderBy createdAt 하나라 단일 필드 색인으로 돈다.
- clMe(sid) 가 권한 문서의 그 번호 sid 와 ver 를 함께 보는지(6장 표대로)는 줄 K 규칙 시험(phase2-rules)에서 subs 경우로 확인해 주기 바란다.

## 붙이는 법(통합 담당)
1. server.js mountApi 의 routers 목록에 './lib/tasks' 를 더한다(deps 그대로: fb, redis, auth, now).
2. public/api.js 에 `export const teacherPatch = (path, body) => tcall('PATCH', path, body);` 를 더한다. 없으면 화면의 과제 닫기와 다시 내기 전체 허용 단추가 "통합 대기" 알림만 낸다(나머지는 동작).
3. 교사 화면(teacher.js 의 반 화면)에 자리를 두고 `import('./tasks.js').then(m => m.mountTeacherTasks(el, { rid }))`, 돌려받은 함수로 화면을 떠날 때 정리.
4. 학생 화면(student.js 기다리기 화면과 lesson.js 수업 화면)에 `mountStudentTasks(el, { rid, sid, drawing: () => ({ lid, page }) })`. 수업 화면에서는 각자 그리기 쪽을 돌려주고, 기다리기 화면에서는 drawing 을 넘기지 않으면 그림 과제가 "수업 화면에서 낼 수 있어요"로 안내된다.
5. 화면 클래스(tasks, task, task-sub, task-thumb, task-feedback, task-state, row, check, muted, btn, primary, big)는 디자인팀 B 의 style.css 토큰에 맞춰 달라.
