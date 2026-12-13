판정: FAIL
후보: b554cea8a6e72ca8

# B 개인정보와 동의 감사 (사전 감사 1회차)

- 기준: 988458e 와 커밋하지 않은 변경. 감사 초점은 A01 C-A01-2, T02 D-T02-5, D-T02-6.
- 대상: lib/quiz-gen.js, public/quiz-extract.js, public/games/astray/, public/quiz-game.js, public/consent.js, lib/purge.js, server.js, 그리고 키 대조를 위해 lib/polls.js, lib/quiz.js, lib/tasks.js, lib/rooms.js.
- 시험 폴더: C:/Users/권준구/AppData/Local/Temp/claude/s/979546733521/scratchpad/audit-b554cea8-r1/B/ (probe-solar.js, probe-purge.js, purge-base.js). 저장소는 고치지 않았다.
- 구현 보고서(T1-Q1)는 코드와 재현을 마친 뒤에 대조했다.

## 확인한 것

1. **Solar 로 가는 몸(가짜 fetch)**. probe-solar.js 로 실제 라우터를 띄워 보낸 요청을 잡았다.
   - 머리글은 Content-Type 과 Authorization 뿐이고, 몸은 model, messages, response_format, max_tokens, temperature 다섯 칸이다. 교사 uid, 반 이름, 반 id 는 몸에 없다.
   - model 은 날짜 붙은 solar-pro-4-260806 이고 contributor 판이 아니다.
   - confirmed 가 없으면 400 confirm_required 로 외부 호출 전에 멈춘다(lib/quiz-gen.js:160).
   - 받는 글은 교사가 보낸 body.text 하나뿐이다. 학생 글, 별명, 번호를 서버가 이어 붙이는 길은 없다. Upstage 를 부르는 곳은 lib/quiz-gen.js 하나뿐이다(전 저장소 검색).
   - 화면 쪽 public/api.js:210 quizGenerate 는 아직 어느 화면에서도 부르지 않는다. 그래서 지금은 API 로만 닿는다.
2. **OCR**. 서버에 OCR 호출이 없다. public/quiz-extract.js 는 쪽 상태(ok, short, empty, image, failed)와 OCR 후보 표시까지만 하고 아무것도 보내지 않는다. buildSourceText 는 기본으로 ok 쪽 글만 잇는다. 이 파일도 아직 어느 화면에서도 불러오지 않는다.
3. **게임 외부 통신**. public/games/astray/index.html 의 CSP 가 default-src 'none', connect-src 'none', img-src data:, script-src 'self' 이다. game.js 와 maze.js 에 fetch, XHR, sendBeacon, WebSocket 이 없다. Three.js 안의 XHR 로더는 쓰지 않는다. 그림은 textures.js 의 data URL 이다. 바깥 신호는 HOST(https 또는 localhost 출처와 정확히 같을 때만) 에서 온 step, pause, resume 셋만 받고, HOST 가 없으면 아무것도 받지도 보내지도 않는다(game.js:11~14, 29, 173~176). 부모 쪽 public/quiz-game.js 는 sandbox="allow-scripts" 단독, referrerpolicy no-referrer, 문제와 정답을 게임에 주지 않는다. 마감 전 실시간 접수로는 움직임을 주지 않는다(stepFor).
4. **오류와 로그 원문**. lib/auth.js:14~21 sendErr 는 5xx 에서 우리 오류의 code 와 message 만 찍고, 우리 오류가 아니면 일반 문구만 돌려준다. Upstage 응답 본문, 키, Authorization 은 로그와 응답에 나가지 않는다. 다만 아래 낮음 2 처럼 Upstage 의 오류 code 문자열 하나는 그대로 나간다.
5. **저장 항목**. 과제 제출(sid, no, ver, kind, text, drawing, 시각, 횟수, feedback), 투표 원표(Redis 'v:<sid>'), 퀴즈 결과(no, answers, score), 실시간 순위(별명과 점수)에 실명이나 연락처 칸이 없다. 퀴즈 생성은 교사 문서에서 consentVer 만 읽는다.
6. **탈퇴 뒤 잔존(실제 모듈로 끝까지)**. probe-purge.js 로 quiz, polls, quiz-gen, tasks 라우터에 실제 요청을 보내 퀴즈 원본, 각자 풀기 회차와 답, 실시간 회차와 첫 문항, 투표, 생성 캐시, 과제와 제출을 만든 뒤 withdrawTeacher 와 정리 작업 run 을 돌렸다.
   - 지금 코드: 정리 뒤 class: 키는 대기열 class:purge 와 1초 창 속도 제한 키(class:rl:…, 짧은 TTL)만 남고, 반과 수업 아래 문서 12개가 모두 지워졌다.
   - 기준 커밋 purge.js(같은 스크립트, base 인자): class:poll:<lid>:<pid>, class:pollcount:<lid>, class:quiz:<rid>:<qid>:<runId>:key 2개, :q0 과 :q1 원표 3개가 남았다. 고치기 전 실패와 고친 뒤 성공을 같은 조건으로 보였다.
   - 1년 미사용 교사 정리도 같은 withdrawTeacher 를 부르므로 같은 길이다. 30일 수업 정리는 기존 시험(tests/purge.test.js 'T02 L' 3건)이 투표 원표와 문항 수 장부 삭제를 확인하고, 관련 시험 81개가 모두 통과했다.
   - LESSON_STAGES 를 mine, redis, subs, doc 으로, ROOM_STAGES 를 dm, redis, tree, doc 으로 바꿔 문서를 지우기 전에 문서 id 로 Redis 키 이름을 다시 만드는 순서가 맞다. delKeys 는 class: 로 시작하는 키만 지운다.
   - 새 Redis 키는 모두 TTL 이 있다: 투표 원표와 장부 31일, 퀴즈 정답 키와 원표 40일, 생성 캐시 30일. 정리를 놓쳐도 보관 약속(수업 30일)보다 크게 넘지 않는다.
7. **동의 화면**. public/consent.js 의 다섯 줄은 DESIGN 5-1 표와 같고, 판 번호는 lib/auth.js 와 public/consent.js 모두 1 이다. 이번 변경은 접근성 손질(aria-disabled, 안내 문구)이고 동의 없이 onAgree 가 불리는 길은 없다(click 처리에서 box.checked 확인).

## 결함

### 중간 1. Solar 로 보내기 전 주소 꼴을 가리지 않는다(국제 전화 꼴, 전각 숫자도 그대로)
- 위치: lib/quiz-gen.js:57~62 scrub. 주석도 "전화번호, 이메일, 주민번호 꼴" 뿐이다.
- 약속: docs/DESIGN.md 7-6 7항 "보내기 전에 전화번호, 이메일, 주소 꼴을 지운다", 감사 기준 privacy.md 3항.
- 실패 장면: 교사가 비상연락망이나 가정통신문 회신 예시가 섞인 자료를 붙여 넣고 확인 칸을 누르면, 주소가 그대로 Upstage 로 간다. confirmed 는 교사의 자기 신고일 뿐 기술적으로 거르지 않는다.
- 재현: `node probe-solar.js` 에서 실제 messages 의 user 글을 출력했다.
  ```
  SENT> 연락처 [가림]          (010-1234-5678, 010 1234 5678, 01012345678 은 가려짐)
  SENT> 전화 [가림]
  SENT> 국제 +82-10-1234-5678
  SENT> 국제2 +82 10 1234 5678
  SENT> 메일 [가림]
  SENT> 주민 [가림]
  SENT> 전각 ０１０－１２３４－５６７８
  SENT> 주소 경기도 ○○시 ○○구 ○○면 ○○로 123
  SENT> 주소2 서울특별시 ○○구 ○○로 152, 101동 202호
  SENT> 우편 (12345)
  ```
  (시험에 쓴 번호와 주소는 지어낸 값이다. 보고서에는 지명 부분을 ○○ 로 바꿔 적었다. 실제 시험 글은 구체 지명이었고 그대로 전송됐다.)
- 구현 보고서 T1-Q1:16 도 "주민번호, 이메일, 전화번호 꼴" 만 적어, 주소가 빠진 채 끝난 것으로 보인다.
- 고칠 방법: (1) scrub 앞에서 NFKC 로 전각 숫자와 기호를 바꾼다. (2) +82 와 82 다음 0 없는 휴대전화 꼴(+82[-\s.]?1\d[-\s.]?\d{3,4}[-\s.]?\d{4})을 더한다. (3) 도로명과 지번 주소 꼴을 더한다. 예: 시도 이름(서울특별시, 경기도 등 17개와 줄임말) 또는 "시, 군, 구" 다음에 "로, 길" + 번호, "읍, 면, 동, 리" + 번지, "N동 N호", 괄호 속 5자리 우편번호. (4) tests/quiz-gen.test.js 에 가짜 fetch 몸에 위 꼴이 남지 않는지 보는 시험을 더한다. 주소 꼴은 완전할 수 없으므로 화면 확인 단계에 "주소와 연락처가 있으면 지우세요" 안내를 함께 둔다.

### 낮음 1. 동의 화면 '맡기는 곳'에 Upstage 가 없다
- 위치: public/consent.js:12, docs/DESIGN.md 5-1 표.
- 판단: 지금 Solar 로 가는 몸에는 교사를 알아볼 값(uid, 이메일, 이름, 반 이름)이 없다(확인한 것 1). 동의서가 고지하는 것은 교사 개인정보이므로, 지금 상태로는 동의 우회나 거짓 고지로 보지 않는다. 다만 감사 기준(privacy.md 2항)은 "퀴즈를 켜면 Upstage" 를 맡기는 곳에 넣도록 하고, 자료 속 이름 같은 개인정보가 Upstage 에서 처리될 수 있다. 라우터는 server.js:38 에서 이미 늘 붙어 있어 UPSTAGE_API_KEY 만 넣으면 API 로 바로 쓸 수 있다.
- 제안: 퀴즈 화면을 잇기 전(퀴즈팀, 화면 연결 차례)에 맡기는 곳에 "Upstage(퀴즈 문항 만들기를 쓸 때 선생님이 넣은 수업 자료 글)" 를 더하고 CONSENT_VER 를 2로 올린다(lib/auth.js 와 public/consent.js 함께, DESIGN 5-1 표도). 또는 최소한 퀴즈 만들기 화면에서 보내기 직전에 "이 글은 Upstage 로 갑니다, 보관과 학습에 쓰지 않는 판" 을 알리는 문구를 둔다. 사용자 확인이 필요한 결정이다.

### 낮음 2. Upstage 오류 code 문자열을 그대로 응답과 로그에 낸다
- 위치: lib/quiz-gen.js:128~129, 138.
- 재현: probe-solar.js 에서 Upstage 가 400 {error:{code:'raw_upstream_code_xyz'}} 를 주면 응답이 `{"error":"raw_upstream_code_xyz", ...}` 이고 로그도 `[class] raw_upstream_code_xyz ...` 다. message 는 우리 문구라 본문 원문은 나가지 않는다.
- 제안: 응답 code 는 ai_failed 같은 우리 값으로 고정하고, 바깥 code 는 길이를 자르고 영숫자만 남겨 로그에만 둔다. 다음 퀴즈 작업 때 함께 고치면 된다(퀴즈팀).

### 낮음 3. 정리 중 경합으로 남을 수 있는 키
- 위치: lib/quiz-gen.js:179~181, lib/purge.js 반 정리 redis 단계.
- 장면: 학년도 끝 반 정리에서 redis 단계가 끝난 뒤 tree 단계가 도는 사이, 아직 주인인 교사가 퀴즈 만들기를 부르면 class:roomkeys:<rid> 해시가 TTL 없이 다시 생기고(안에는 캐시 키 이름만), 캐시 값은 30일 남는다. 퀴즈 회차를 그 사이 만들면 정답 키와 원표도 40일 남는다. 또 lib/quiz.js:205~214 와 lib/polls.js:112~114 는 Redis 키를 먼저 쓰고 문서를 나중에 써서, 문서 쓰기가 실패하면 정리 작업이 이름을 다시 만들 수 없는 키가 TTL 까지 남는다.
- 영향: 모두 TTL 이 있어 길어야 40일이고 학생 실명은 없다(원표 값에 번호와 답). roomkeys 해시만 TTL 이 없지만 키 이름뿐이다.
- 제안: quiz-gen 에서 반 상태가 'deleting' 이거나 정리 대기열에 있으면 거절하고, roomkeys 해시에도 넉넉한 TTL(예: 400일)을 건다. 저장소 감사(C)와 함께 다음 회차에 확인한다.

### 낮음 4. 글 뽑기 도구를 jsdelivr 에서 받는다(아직 화면에 안 이어짐)
- 위치: public/quiz-extract.js:9~19, 144~172.
- 판단: 허용 목록(Pretendard, Firebase SDK)에 없는 외부 CDN 이다. 고정 판과 sha256 확인, credentials 'omit' 이 있고 자료는 보내지 않으므로 추적 요청은 아니다. DESIGN 7-6 1항이 pdf.js 와 @rhwp/core 를 정했다.
- 제안: 화면에 잇기 전에 public/vendor/ 로 같은 파일을 옮겨 같은 출처에서 받거나, 허용 목록에 "pdf.js 6.5.438, @rhwp/core 0.9.1 (jsdelivr, sha256 고정)" 을 적어 둔다(퀴즈팀, 화면 연결 차례).

## 미검증
- 실제 Upstage 호출과 실제 Upstash, Firestore 에서의 정리는 하지 않았다(운영 자격 증명 사용 금지). 가짜 fetch 와 tests/fakes 로만 확인했다. fake-fb 의 list 쪽 넘김이 운영과 같은지는 저장소 감사(C) 몫이다.
- 브라우저에서 게임 iframe 의 실제 네트워크 요청은 띄워 보지 않았다(게임이 아직 화면에 안 이어짐). CSP 와 코드 검색으로 판정했다.
- 퀴즈 화면과 OCR 이 아직 없어 "교사가 눌렀을 때만 OCR" 은 코드상 보내는 길이 없음만 확인했다.

## 요약
중간 1(주소 꼴 가림 없음), 낮음 4. 탈퇴와 1년 미사용 정리 뒤 투표, 퀴즈, 생성 캐시 Redis 키와 과제, 투표, 퀴즈 문서가 모두 지워지는 것은 기준 커밋과 견주어 재현으로 확인했다. 게임은 외부 통신이 없다.
