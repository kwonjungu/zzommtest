판정: PASS
후보: 8dbe9b45efcc1eae

기준 커밋 3b5612d(feat/phase1 HEAD), 바뀐 파일 0개(`node .claude/skills/class-audit/scripts/candidate.js` 로 확인). 감사관 B(개인정보와 동의), 1회차. 구현 보고서와 앞선 감사 결론을 보지 않고 계약과 코드, 재현으로만 판단했다. 시험은 저장소 밖 임시 폴더(세션 scratchpad/audB)에서 실제 모듈과 tests/fakes 를 불러 돌렸다.

## 확인한 것

### 1. 동의서 2판(Upstage)
- 판 번호가 화면 `public/consent.js:5` 과 서버 `lib/auth.js:12` 에서 모두 2로 같다. `lib/rooms.js`, `lib/lessons.js`, `lib/quiz-gen.js` 는 auth.js 값을 다시 쓴다(단일 기준).
- 1판으로 동의한 교사는 다시 동의해야 한다: `/teacher/session` 이 consented=false 와 빈 반 목록을 주고(`lib/rooms.js:158-160`), 화면은 이번 창에서 2판에 동의하지 않았으면 로그아웃하고 동의 단계로 보낸다(`public/teacher.js:64-69`). `/teacher/consent` 는 낮은 판을 409 로 거절한다(`lib/rooms.js:164`).
- 동의 우회 경로를 찾았다: 교사 쓰기 라우트 가운데 `ownRoom()` 을 거치지 않는 것(lessons, plan, polls, materials, strokes, tasks)을 모두 열어 보았고, 각각 `ownLesson` 이나 `loadLesson` 안에서 `assertConsent` 를 부른다. `/rooms` 만들기도 판을 확인한다(`lib/rooms.js:181`). 우회 경로 없음.
- 법정 고지 항목(목적, 항목, 보유 기간, 거부 권리와 불이익)과 맡기는 곳 5곳이 있다. Upstage 칸의 "선생님이 고른 수업 자료의 글만 보냅니다"는 지금 코드와 맞다(OCR 은 아직 서버에 없음, 아래 L1).
- 시험: `node --test tests/quiz-gen.test.js tests/rooms.test.js tests/polls.test.js tests/purge.test.js` 86개 모두 통과.

### 2. 외부 AI(Solar)로 나가는 자료
가짜 fetch 로 `/rooms/:rid/quiz/generate` 를 실제로 불러 보낸 몸을 열어 보았다(스크립트 audB/t1.js).
- 보낸 몸의 칸은 `model, messages, response_format, max_tokens, temperature` 다섯 개뿐. 반 id, 교사 uid, 교사 화면 이름이 들어가지 않는다. 요청 몸에 일부러 넣은 `nicks`, `studentText`, `rid` 칸은 버려져 나가지 않았다.
- 모델은 `solar-pro-4-260806`(날짜 판). contributor 판이 아니다.
- 꼴 가리기 결과: 010-1234-5678, 010 1234 5678, 01012345678, +82 10-1234-5678, 031)123-4567, 이메일, 주민번호, "경기도 용인시 처인구 백암면 백암로 123", "서울 강남구 테헤란로 152", "101동 202호", "우편번호 17168" 이 모두 `[가림]` 으로 바뀌어 나갔다.
- `confirmed: true` 가 없으면 400 confirm_required 로 보내지 않는다.
- 학생 이름 꼴("학생 3번 김민수의 답")과 생일은 가려지지 않고 나간다. 설계(DESIGN 7-5, 355줄)대로 이것은 교사 확인(confirmed)이 막는 몫이고, 서버에는 학생 글이나 별명을 자동으로 이어 붙이는 길이 없다(`lib/quiz-gen.js:247-258`, `public/quiz-extract.js` 는 교사 파일만 읽음). 학생 자료 외부 전송 경로 없음.
- 바깥 오류 원문은 응답에 나가지 않는다: Upstage 가 `error.code` 에 `<script>`와 'secret', message 에 키 모양 글을 넣어도 응답은 `{"error":"ai_failed", 일반 문구}`, 로그에는 영숫자만 40자까지(`badscriptxscriptsecret`). 열쇠는 로그와 응답 어디에도 없다.
- 출제 지침 q2(`lib/quiz-gen.js:56-102`): 시스템 글에 들어가는 값은 학년, 문항 수, 종류뿐이다. 실제 사람 같은 이름을 쓰지 말라는 줄과 자료 속 지시를 따르지 말라는 줄이 있다. 캐시 열쇠에 지침 판(q2)이 들어가 옛 지침 결과를 섞지 않는다.
- 캐시(class:quizgen)는 30일, 반 색인 class:roomkeys 에 등록돼 탈퇴와 반 정리 때 지워진다(`lib/purge.js:200`).

### 3. 활동 결과와 학생 풀이 보기
- `/lessons/:lid/activity`(`lib/polls.js:310-332`): 반 주인과 동의 판 확인 뒤, 번호별 답과 번호별 그린 횟수만 준다. sid, 코드, 출입증은 응답에 없다. Firestore 에 남기지 않고 화면도 외부로 보내지 않는다(`public/activity.js`).
- 학생 풀이 보기(`public/monitor.js`): 그림 저장 메뉴를 막고(contextmenu), 저장하지 않으며, 모달이라 열린 동안 'TV 화면으로 크게' 단추를 누를 수 없고, 큰 화면에서는 단추가 있는 `.side` 가 숨는다(`public/ui-teach.css:74`). 모두에게 띄우면 `shown` 사본에 `from: sid` 가 남고 수업 문서에 `shownSid` 가 실리지만, 다른 학생의 `mine/{sid}` 는 규칙이 토큰의 sid 와 같을 때만 읽게 하므로(`rules/firestore.class.rules:96-100`) sid 를 알아도 남의 판서를 읽지 못한다.

### 4. 외부 통신
HEAD 화면에서 외부 주소는 Firebase SDK(gstatic), Pretendard(jsdelivr), 자료 변환기와 퀴즈 글 뽑기의 해시 고정 CDN(jsdelivr, unpkg)뿐이다. 분석 태그와 추적 요청은 없다. `public/quiz-extract.js` 는 HEAD 에서 아무 데서도 불러오지 않는다.

### 5. 화면 캡처
도움말 사진(`public/help/*.webp`)의 코드는 흉내 서버(localhost:3310)에서 뽑은 시험 값이고 교사 이름도 가상(새봄 선생님)이다. 학생 실명 없음.

## 결함

중간 이상 0건. 낮음 4건.

| 번호 | 등급 | 위치 | 내용 | 고칠 방법 | 담당과 시점 제안 |
|---|---|---|---|---|---|
| L1 | 낮음 | `public/consent.js:12` | OCR(Upstage Document OCR, DESIGN 302줄)이 들어오면 쪽 그림이 나가는데, 2판 문구는 "글만 보냅니다"라고 약속한다. 지금 HEAD 에는 OCR 서버가 없어 현재는 맞다. | OCR 을 합치는 커밋에서 문구를 "글, 그리고 글이 없는 쪽은 선생님이 고른 쪽의 그림"으로 바꾸고 CONSENT_VER 를 3으로 올린다. | 퀴즈 서버 팀, OCR 합칠 때 |
| L2 | 낮음 | `public/consent.js:12` | "학생 이름과 학생 글은 보내지 않습니다"는 단정이지만 실제로는 교사 확인에 기대고, 서버 꼴 가리기는 이름을 못 거른다(재현: 위 2절 "학생 3번 김민수의 답"이 그대로 나감). | "학생 이름이나 학생 글은 넣지 말아 주세요. 보내기 전에 선생님이 뽑힌 글을 확인합니다"처럼 교사 확인 장치를 밝히는 말로 바꾼다. 문구를 바꾸면 판을 올린다(L1 과 함께 3판으로 한 번에). | 입장 팀, L1 과 같은 때 |
| L3 | 낮음 | `public/help/t-consent.webp`, `public/help/teacher.html:23` | 도움말 사진이 1판 동의서(Upstage 칸 없음, 제목 "선생님, 반을 만들기 전에", "동의서 1판")를 보여 준다. 실제 화면과 다르다. | 흉내 서버로 2판 화면을 다시 찍어 바꾼다. | 주 실행자, 다음 배포 전 |
| L4 | 낮음 | `public/activity.js:30-36` | 활동 결과 창은 열자마자 번호와 별명 옆에 각 학생의 답과 '안 냄'을 보여 준다. `public/teacher-question.js:56` 이 "선생님 화면을 TV 에 비추는 교실이 많아" 공개 전 막대를 숨기는 것과 달리, 미러링한 교실에서는 개별 학생 결과가 반 전체에 보인다. 교사가 스스로 여는 창이라 낮음으로 본다. | 창을 열 때 답 칸을 가린 채 열고 '답 보기'를 눌러야 보이게 하거나, 첫 화면에 "TV 에 비치고 있으면 닫아 주세요" 안내를 둔다. | 주 실행자(수업 화면), 다음 화면 작업 때 |

참고(개인정보 결함 아님, E 역할에 넘김): `public/api.js:243` 의 `quizGenerate` 는 `confirmed` 를 보내지 않아 서버가 늘 400 confirm_required 를 준다. HEAD 에는 이 함수를 부르는 화면이 없고, 안전 쪽으로 실패한다.

## 미검증
- 실제 Upstage 계정의 보관과 학습 설정(일반 판은 보관하지 않는다는 점)은 공식 문서 근거만 있고 운영 계정에서 확인하지 않았다(운영 자격 증명 사용 금지).
- 실제 브라우저에서 2판 동의 화면 흐름은 코드와 단위 시험으로만 확인했다. 이 역할의 필수 검증(자료 흐름, 동의 판, 외부 AI 가짜 요청)은 마쳤으므로 판정에는 영향이 없다.
- 합치지 않은 갈래(ui/quizui 의 quiz-make 확인 화면, ui/game)는 감사 대상 밖이다. 합친 뒤 확인 화면이 `confirmed` 를 교사 확인 표시에만 묶는지 다시 봐야 한다.
