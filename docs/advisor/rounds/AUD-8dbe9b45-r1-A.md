판정: PASS
후보: 8dbe9b45efcc1eae

# A 보안과 권한 감사 1회차(후보 8dbe9b45)

- 기준 커밋 3b5612d(가지 feat/phase1), 바뀐 파일 0개. 감사 도중 HEAD 가 d22e31c 로 올라갔으나 바뀐 것은 docs/advisor/rounds 의 보고서 4개뿐이라(git diff --stat 3b5612d HEAD) 감사한 코드와 규칙은 후보와 같다.
- 범위: 초기 앱 전체(server.js, lib 전부, rules/firestore.class.rules, rules/storage.class.rules, public 의 출입증 저장과 innerHTML, 미니 게임 다리). 과제와 퀴즈는 CLASS_FEATURES 로 켜야 붙지만 켰을 때 기준으로 함께 봤다.
- 저장소는 고치지 않았다. 시험은 git archive 사본과 작업 폴더 밖 임시 폴더의 탐침 스크립트로 했다. 운영 Firebase, Redis, rules/check.js, rules/publish.js 는 쓰지 않았다.

## 1. 확인한 것

### 1-1. 시험 전체
- `node --test tests/*.test.js`: 291개 중 290 통과. 실패 1개는 git archive 사본에서 vendor LICENSE 줄 끝이 바뀐 탓이며, 작업 폴더에서 `node --test tests/convert.test.js` 는 8개 모두 통과했다(감사 결함 아님).
- `node --test tests/phase2-rules.test.js`: 로컬 Firestore 에뮬레이터가 실제로 떠서 14개 모두 통과(건너뜀 0). 규칙 원문 rules/firestore.class.rules 를 그대로 읽는 시험이다.
- 합본 rules/out/firestore.zzoom.merged.rules 의 class_ 블록에서 주석을 뺀 본문이 원문과 같은지 diff 로 비교했다. 같다(주석 낱말만 다름).

### 1-2. 탐침 재현(실제 라우터 전부 + lib/auth.js createAuth + 가짜 저장소, 과제와 퀴즈 켬)
스크립트: 작업 폴더 밖 임시 폴더의 probeA.js(포트 3341). 두 교사, 두 반, 학생 셋. 결과 59개 가운데 기대와 다른 것은 아래 L1 하나.
- 다른 반 쓰기: 반2 수업에 반1 학생이 접속 신호, 손, 판서, 수업 토큰, 쪽 그림 요청을 보내면 모두 403 other_room. 반2 퀴즈 답도 403.
- 남의 반 교사: 상태 바꾸기, 닫기, 교사 수업 토큰, 순서 보기, 질문 만들기, 활동 결과, 판서, 자료 등록, 반 토큰, 퇴장, 퀴즈, 과제 12경로 모두 403 not_owner.
- 동의 판 번호: 교사 기록의 consentVer 를 하나 낮추면 위 12경로가 모두 403 consent_required(lessons, strokes, plan, polls, materials, quiz, tasks, rooms 의 ownRoom 모두).
- 투표: 학생 답 응답은 {ok, accepted} 뿐, 공개 전 문항 문서에 result 없음.
- 실시간 퀴즈: 회차 문서에 items 없음, 실시간 문서에는 문제와 보기만(answer 없음), 학생 답 응답은 {accepted, again} 뿐(정오 없음), 문항 마감 전 students/{sid} 문서 없음.
- 번호 넘기기 뒤 옛 출입증: 401 pass_revoked.
- 퇴장 뒤: 손, /refresh, 수업 토큰, 쪽 그림, 내 답 조회 모두 403 blocked, 같은 코드로 다시 입장도 blocked.
- 3시간 자동 닫기 뒤(시계만 넘김, 아무도 닫지 않음): 손, 접속 신호, 판서, 수업 토큰, 쪽 그림, 내 답 조회, 투표 답, 실시간 퀴즈 답 모두 409 lesson_closed. /refresh 는 반 토큰만 주고 lesson 은 null.

### 1-3. 코드 대조(기준 목록 security.md 1~8)
1. 교사 경로: lib/google-id.js 가 alg RS256, kid, 서명, aud, iss, exp, iat, auth_time, sub, sign_in_provider google.com 을 모두 본다. 모르는 kid 로 인증서 다시 받기는 60초에 한 번. 반 주인과 동의 판은 auth.ownRoom 과 각 모듈 ownLesson(assertConsent)이 본다. quiz-gen 도 ownRoom 과 자체 동의 확인.
2. 학생 경로: auth.checkPass 가 출입증 해시, 24시간 막힘, 권한 문서의 그 번호 ver 와 sid 를 매번 비교한다. /join 은 출입증을 만든 뒤 막힘과 코드와 ver, sid 를 다시 보고 무른다. 쪽 그림과 과제 제출은 권한 문서를 한 번 더 비교한다.
3. 반과 수업 경계: 학생 수업 쓰기는 모두 assertLessonWritable(people, polls, strokes 의 lessonGuard, quiz 실시간) 또는 같은 판정(materials 의 readLessonGate, tasks 의 lessonOpen 과 liveLid 비교)을 거친다.
4. 수업 닫기: 손으로 닫으면 liveLid 를 비우고, 자동 닫기는 문지기가 그 자리에서 ended 로 바꾼다. 맞춤 토큰 until 은 closeAt 을 넘지 않는다(tokens.js claimsFor).
5. Firestore 규칙: 모든 쓰기 false, access 읽기 false, 학생 반 읽기는 ver 와 sid, 수업 읽기는 liveLid 까지 본다. mine, subs, dm, hands, runs/students 는 sid 일치, people, plan, assets, drafts, quizzes 원본은 교사만. 쭘 블록은 zz 클레임, 수업 블록은 cl 클레임이라 서로 못 읽는다. class_teachers 는 구글 세션 본인만. Storage class/ 는 읽기 쓰기 모두 false.
6. 정답 조기 노출: 퀴즈 원본은 교사만, 정답 키는 Redis 에만. 각자 풀기 회차 문서는 publicItem(문제와 보기)만. 각자 풀기는 마감 전 정오만, 정답과 해설은 마감 뒤 students/{sid} 에만. 투표 집계는 공개 때 처음 문서에 적힌다. 준비한 질문은 drafts(교사만)에 있고 낸 뒤에야 polls 로 나온다. 아직 오지 않은 쪽은 revealed 에 없어 쪽 그림 경로가 403.
7. 미니 게임: public/quiz-game.js 는 sandbox="allow-scripts" 만, 받을 때 ev.source 와 origin 'null' 확인, 게임 쪽(game.js)은 부모 창과 host 출처 확인, 문제와 정답을 보내지 않는다. 게임 페이지 CSP 의 script-src 는 'self' 만. 이 다리는 아직 수업 화면 어디에서도 불리지 않는다(게임 갈래 미합침).
8. 학생 코드 원문: Redis 에는 HMAC 만, 원문은 반 만들기와 새로 뽑기 응답에만, 서버와 화면 로그에 없음. QR 주소는 #code= 조각이고 app.js 가 replaceState 로 지운다. 틀린 코드 제한은 코드를 보기 전에 INCR 로 먼저 세어 동시 요청에도 IP 분당 30을 넘지 않고, 맞으면 자기 몫만 되돌린다. 기기 분당 10도 먼저 센다(머리가 없으면 IP 로).
- 화면 innerHTML: polls.js, seats.js, teacher-question.js 는 모두 esc 를 거친다. ui.js 의 html 은 자체 SVG(QR)에만 쓴다.

### 1-4. 앞선 감사와 대조(독자 검토 뒤)
- AUD-b554cea8-r1-A 의 L1(퀴즈 무효 경로 속도 제한 없음)은 이번 후보에도 그대로 남아 있다(아래 L2). L2(게임 직접 열기)는 게임이 아직 연결되지 않아 이번 범위 밖이다.

## 2. 결함

중간 이상 결함은 없다. 낮음 셋.

### L1(낮음) 번호를 넘겨받은 학생이 같은 수업에서 앞 학생의 함께 판서 선을 지울 수 있다
- 위치: lib/strokes.js:203(who 가 'n'+번호), lib/strokes.js:280(지우기 주인 확인이 d.by === who). 사람별 선 장부(LUA reserve, 112행)도 같은 who 를 쓴다.
- 실패 장면: 수업 중 교사가 1번을 다른 학생에게 넘기면(reassign, sid 바뀜) 새 학생의 by 도 'n1' 이라, 앞 학생이 함께 쪽에 그린 선을 '내 선'으로 지울 수 있고 앞 학생이 쓴 사람별 300선 몫도 이어받는다.
- 재현: probeA.js 에서 1번 학생이 함께 쪽에 선 하나 저장(201) 후 교사가 1번 reassign, 새 코드로 들어온 학생이 DELETE /lessons/{lid}/strokes/{id} 를 보내면 200 {"ok":true}.
- 낮음으로 본 까닭: 함께 쪽 선은 반 모두가 보는 공개 자료이고, 열람이 아니라 지우기이며, 수업 중 번호 넘기기라는 드문 교사 동작이 있어야 한다. 교사도 그 선을 지울 수 있는 자리다.
- 고칠 방법: 선 문서에 by 와 함께 sid 를 두고(공개 문서라 sid 대신 sha256(sid) 앞부분 같은 짧은 표지) 지우기와 사람 장부는 그 값으로 비교한다. 담당: 주 실행자(판서), 다음 판서 수정 때.

### L2(낮음) 퀴즈 무효 경로에만 교사 속도 제한이 없다
- 위치: lib/quiz.js:378~395. 다른 교사 퀴즈 경로는 rate(quizT) 를 부르는데 void 는 부르지 않는다. 한 번에 students 문서를 최대 300개 읽고 하나씩 고쳐 쓴다.
- 실패 장면: 반 주인 교사(동의 완료)만 부를 수 있으므로 권한 우회는 아니다. 같은 요청을 되풀이하면 읽기와 쓰기가 그만큼 늘어난다.
- 고칠 방법: 다른 경로와 같이 `await rate(req.teacher.uid, 'quizT', RATE.teacherPerSec)` 를 첫 줄에 둔다. 담당: 퀴즈와 과제 서버 팀, 퀴즈를 켜기 전.

### L3(낮음) 수업 앱 본 화면에 CSP 가 없다
- 위치: public/index.html(meta CSP 없음), vercel.json(headers 없음). 게임 페이지에만 CSP 가 있고 그쪽 style-src 에는 'unsafe-inline' 이 있다(script-src 는 'self' 만이라 참고).
- 실패 장면: 지금은 학생과 교사가 넣는 글(별명, 질문, 짧은 답, 보기)이 모두 esc 를 거쳐 실제 주입 경로는 찾지 못했다. 다만 출입증이 sessionStorage 나 localStorage 에 있어, 나중에 이스케이프 하나를 빠뜨리면 막아 줄 두 번째 벽이 없다.
- 고칠 방법: vercel.json headers 로 script-src 'self' 와 Firebase, jsdelivr 출처만 연 CSP, frame-ancestors 'none', object-src 'none' 을 건다. 담당: 주 실행자, 운영 배포 전 미리보기에서 Firebase 로그인과 구독이 깨지지 않는지 함께 확인.

### 참고(결함 아님)
- 학생이 읽을 수 있는 반 문서(class_rooms/{rid})에 owner(교사 Firebase uid)가 들어 있다. 이 값으로 class_teachers 를 읽을 수는 없다(구글 세션 본인만). 노출 범위 판단은 B 몫.
- 탈퇴나 반 정리 뒤에도 이미 받은 교사 맞춤 토큰은 until(최대 1시간)까지 그 반 읽기가 된다. 자기 자료이고 학생 출입증과 학생 토큰은 탈퇴 때 ver 를 올려 바로 끊긴다.
- /api/maintenance/purge 의 CRON_SECRET 비교는 일반 문자열 비교다. 네트워크 너머 시간 차 공격은 현실성이 낮다.

## 3. 미검증
- 운영 Firestore 에서 구독 중 퇴장과 손으로 닫기 때 구독이 permission-denied 로 끊기는지(tests/rules.test.md L01, L02): 운영 자격 증명을 쓰지 않는 규칙에 따라 못 했다. 에뮬레이터 시험(phase2-rules)으로 같은 규칙의 단건 읽기 거절은 확인했다. 기준 목록 필수 항목은 아니며 미리보기 실증(D-A01-4) 때 실행자가 확인할 몫이다.
- 위를 빼고 기준 목록 1~8 의 필수 검증은 모두 했다.
