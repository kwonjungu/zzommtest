# 1단계 작업 줄 H: 화면과 서버 맞추기, 수업 화면 접착, 가짜 서버 점검

작업 폴더 zzoom-class, 브랜치 feat/phase1(628e5ff 위). 커밋하지 않았다. 고친 파일은 public/api.js, public/teacher.js, public/student.js, public/lesson.js 와 새 파일 scripts/dev-fake.js 뿐이다. lib/, server.js, tests/, public/draw.js, public/seats.js 는 건드리지 않았다.

## 1. 화면과 서버가 어긋났던 곳(화면 쪽을 고침)

| 곳 | 어긋남 | 고친 것 |
|---|---|---|
| 동의 요청 | 몸에 agree 가 없어 400 consent_required | {ver, agree:true, name} |
| 교사 세션 응답 | 화면은 s.teacher 를 기대, 서버는 {consentVer, consented, name, rooms, maxStudents} | consented 와 name 으로 판단 |
| 수업 열기 응답 | 화면은 r.lesson.lid, 서버는 {lid, lesson} | r.lid. 이미 진행 중이면 409 lesson_live 의 lid 로 이어 감 |
| 수업 닫기 | 화면은 /state {status:'ended'} | POST /lessons/:lid/close |
| 교사 토큰 | 화면은 /rooms/:rid/teacher 에 lid 를 넘김(서버는 무시) | 수업이면 /lessons/:lid/teacher-token, 아니면 /rooms/:rid/teacher |
| 교사 토큰 갱신 | 화면은 /refresh(학생 전용)를 교사 헤더로 부름 | 같은 교사 토큰 경로를 다시 부름 |
| 학생 입장과 갱신 응답 | token 이 문자열이라고 가정, 서버는 token:{token,until}, lesson:{lid,token,until}|null | flatTokens 로 펴서, 수업 토큰이 있으면 그것으로 로그인(수업 토큰에도 rid 클레임이 있어 반 자료 규칙도 지남) |
| 오류 코드 | bad_code, blockedUntil | code_wrong(404), blocked 의 extra.until, 내보내짐 코드 pass_revoked, pass_invalid, pass_required, blocked |
| 코드 카드 | 서버가 'ABCD-EFGH' 로 주는데 화면이 다시 끊어 하이픈이 두 번 | 하이픈 떼고 다시 표시, QR 에는 8자리 원문 |
| 학생 sid | 입장 응답에 sid 가 없음 | 'class' 앱 토큰 클레임에서 읽음(classClaims) |
| 맞춤 토큰 로그인 실패 | Firebase 원문 오류가 학생 화면에 그대로 | realtime_failed 로 바꿔 "다시 들어가기" 화면 |

## 2. 수업 화면 접착(public/lesson.js)
- mountBoard: draw.js 의 createBoard 에 도구 막대(펜 3색, 형광펜 3색, 도형 6종, 모눈, 채우기, 쪽 지우기)를 붙였다. 구독은 함께 그리기면 class_lessons/{lid}/strokes 의 지금 쪽만(page ==), 학생 각자 그리기면 mine/{sid}/strokes, 띄우기 사본 shown 은 지금 쪽 위에 겹쳐 그린다. 함께 쪽의 지우기 세대는 pages/p{n} 문서를 구독한다. 각자 쪽 세대는 규칙이 읽기를 막아(아래 3-2) 저장 오류 stale_epoch 의 epoch 로 맞춘다. 수업 쪽(0부터)과 판서 쪽(1부터)이 달라 판서 쪽 = 수업 쪽 + 1 로 잇는다. 판서 잠금은 학생 보드를 잠근다. 네트워크와 5xx 는 retry 로 표시해 draw.js 가 모아 두었다 다시 보낸다.
- mountSeats(교사): people, hands, class_rooms/{rid}/seats(별명)를 구독해 renderSeats 로 그리고 15초마다 다시 그린다(90초 끊김 판정). 칸을 누르면 각자 그리기 때는 띄우기와 내리기(/show 뒤 state shownSid), 아니면 바로 내보내기(kick).
- mountStudentBar(학생): seats.js 의 startHeartbeat(60초, 이탈과 복귀 5초 묶음, 나가기 sendBeacon 에 출입증을 본문으로)와 손들기 단추(자기 hands/{sid} 구독).
- 수업 문서 구독이 permission-denied 면(내보내짐, 손으로 닫음) 학생 화면은 서버에 다시 물어 내보내짐(막힘 시각)인지 수업 끝인지 가른다. 50분 토큰 갱신은 api.js 의 startRefresh.

## 3. 서버 쪽 문제(고치지 않음, 실행자 몫)

1. **[막힘] 접속 신호와 손들기가 운영 조립에서 404.** server.js 가 deps.lessonGuard = lessons.assertLessonWritable(fb, lid, rid, now) 를 모든 라우터에 넘기는데, lib/people.js 는 guard(lid, student) 모양으로 부른다. 그래서 fb 자리에 lid 문자열이 들어가 heartbeat 와 hand 가 언제나 404 not_found 다(가짜 서버에서 재현: heartbeat 404, 판서 201). 고칠 길: server.js 에서 people 에만 `lessonGuard: (lid, s) => lessons.assertLessonWritable(fb, lid, s.rid, Date.now())` 를 주거나 people 에 lessonGuard 를 넘기지 않기(기본 guard 사용). scripts/dev-fake.js 도 server.js 와 같은 조립이라 같은 문제를 보인다(일부러 맞춰 둠).
2. **각자 쪽 지우기 세대를 학생이 못 읽음.** rules/firestore.class.rules 의 mine/{sid} 아래에 pages 가 없다(strokes 만). 학생 화면은 stale_epoch 로 맞추지만, 다른 기기에서 지운 뒤 옛 선이 한동안 보일 수 있다. mine/{sid}/pages/{p} 읽기(교사와 clLMe)를 더하면 된다.
3. **반 목록에 진행 수업 표시 없음.** myRooms 가 liveLid 를 주지 않아 화면은 늘 "수업 열기"로 보이고, 누르면 409 lesson_live 로 그 수업에 이어 들어간다(동작은 됨). 권한 문서의 liveLid 를 함께 주면 "수업으로 가기"가 바로 보인다.
4. 수업 쪽(page 0부터)과 판서 쪽(1부터) 기준이 다르다. 화면에서 +1 로 잇지만 한 기준으로 맞추면 덜 헷갈린다.

## 4. 가짜 서버와 화면 점검
- scripts/dev-fake.js: 가짜 fb, redis, 구글 검증기(Bearer fake-google:<uid>)로 lib 라우터를 그대로 붙이고, 교사 t1 동의와 반 하나(3명)를 만들어 학생 코드를 콘솔에 찍는다. `node scripts/dev-fake.js 3310`.
- Playwright(파이썬, 크로뮴) 결과
  - 첫 화면: 뜸, 콘솔 오류 0
  - 교사 동의 화면: 표 5줄, 체크 전 로그인 단추 잠김, 체크 뒤 풀림, 콘솔 오류 0
  - 학생 입장(820x1180 태블릿 크기): 코드에 없는 글자(0) 안내, 'ZZZZ-ZZZZ' 끊어 보이기, 틀린 코드 안내, 맞는 코드 뒤 별명 화면, 단추 높이 57px. 콘솔의 404, 409 는 일부러 넣은 틀린 코드와 별명 필요 응답이다. 400 은 아래 한계.
- API 흐름(가짜 서버): 세션, 수업 열기 201, 다시 열기 409 lesson_live 같은 lid, 교사 수업 토큰 200, 학생 입장에 수업 토큰 포함, 판서 저장 201, 내보낸 뒤 /refresh 403 blocked(until 포함), 수업 닫기 200. heartbeat 만 404(3-1).

## 5. 한계
- 맞춤 토큰 로그인과 Firestore 구독은 실제 Firebase 가 있어야 동작한다. 가짜 서버의 토큰('fake.…')은 Firebase 가 거절해 학생 화면이 "실시간 연결을 열지 못했어요"로 간다(400). 그래서 판서 구독, 좌석표, 내보내짐 때 구독 끊김, 50분 갱신, 구글 로그인 팝업은 브라우저에서 확인하지 못했다. 미리보기 배포(실제 Firebase, 구글 제공자 켠 뒤)에서 확인해야 한다.
- 교사 화면의 반 목록 이후(구글 로그인이 필요)는 브라우저로 보지 못하고 API 로만 확인했다.
