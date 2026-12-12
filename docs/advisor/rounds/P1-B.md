# 1단계 작업 줄 B 보고 — 구글 로그인 확인, 동의, 반, 학생 코드, 입장, 좌석

## 만든 파일(이것만)
| 파일 | 내용 |
|---|---|
| lib/google-id.js | 구글 ID 토큰 검증(공개 인증서, fetch 주입, max-age 캐시, 모르는 kid 면 한 번 더 받기). alg RS256, 서명, aud, iss, exp, iat, auth_time, sub, sign_in_provider = google.com 확인 |
| lib/auth.js | createAuth({fb, redis, google, now}) 가 teacher(), ownRoom(), student(), checkPass() 를 준다. 학생은 X-Class-Pass 의 해시로 Redis 출입증을 찾고, 24시간 막힘과 권한 문서의 그 번호 ver, sid 를 견준다. wrap, sendErr, accessPath 도 내보냄 |
| lib/rooms.js | 계약의 B 줄 라우트 전부(설계서 10장): /teacher/session, /teacher/consent, DELETE /teacher, GET/POST /rooms, /rooms/:rid/teacher, seats/:no/reissue, reassign, kick, unblock, /join, /refresh. 상수 CONSENT_VER=1, MAX_STUDENTS=30, BLOCK_MS=24시간 |
| tests/google-id.test.js | 5개 |
| tests/rooms.test.js | 12개 |

## 시험
`node --test tests/rooms.test.js tests/google-id.test.js` : pass 17, fail 0.
확인한 것: 동의 없이 반 만들기 거절, 동의 판 번호 다르면 거절, 학생 칸 합계 30, 코드 원문이 Firestore 와 Redis 어디에도 없음, 별명 처음 한 번, 진행 수업이 있으면 수업 토큰(until = 자동 닫기 시각), 퇴장 뒤 옛 출입증 바로 무효와 같은 코드 24시간 막힘(23시간 뒤에도 막힘, 24시간 뒤 풀림, 교사가 일찍 풀기), 코드 새로 뽑기(sid 유지), 번호 넘기기(sid 새로, 별명 다시), 좌석 바꾸기가 liveLid 를 건드리지 않음, 틀린 코드 IP 분당 30과 기기 분당 10, 429 에 Retry-After, 맞는 코드 30명 연달아 통과, 탈퇴 뒤 반과 코드 색인과 동의 기록 삭제, 모든 Redis 키 class: 접두사.

## server.js 에 붙이는 법
```js
const { createAuth } = require('./lib/auth');
const { createGoogleVerifier } = require('./lib/google-id');
const fb = require('./lib/shared/fb').createFbFromEnv();
const redis = require('./lib/shared/redis').createRedisFromEnv();
const google = createGoogleVerifier({ projectId: process.env.FIREBASE_PROJECT_ID });
const auth = createAuth({ fb, redis, google });
app.use('/api', require('./lib/rooms').createRouter({ fb, redis, auth }));   // CLASS_CODE_SECRET 필요
```
fb 가 없으면(서비스 계정 미등록) 이 라우터는 503 no_firebase 를 준다. 다른 줄(C~E)도 같은 auth 객체를 받으면 된다. 학생 출입증 헤더는 X-Class-Pass, IP 는 X-Forwarded-For 첫 값(Vercel).

## 실행자가 정한 것
- 동의 요청 몸: `{ver, agree:true, name}`. 화면 이름 20자, 반 이름 30자, 별명 10자
- 코드 색인 값은 `{rid, no}` 만(ver 는 권한 문서에서 읽음). 색인 수명은 학년도 끝 + 하루
- 출입증 수명은 학년도 끝(한국 시각 2월 말)까지. 3월부터 다음 해 2월까지를 한 학년도로 셈
- 퇴장 때 seats/{no}.blockedUntil 도 적어 교사 화면이 풀리는 시각을 보이게 함. 다시 들어오면 0
- 번호 넘기기는 그 번호의 막힘도 지운다(새 학생이라서)
- 반 만들기 교사당 분당 60번(실수로 연달아 누름 막기, 남용 상한 아님)
- 진행 수업 토큰은 수업 문서가 status 'ended' 가 아니고 closeAt 이 남았을 때만

## 막힌 점과 다른 줄에 넘길 것
1. **공통 파일 요청**: 반별 코드 색인 키 `class:roomcodes:{rid}`(해시: 번호 → 코드 HMAC)를 lib/rooms.js 안 roomCodesKey 로 만들었다. 계약상 키 이름은 shared/redis K 에 모아야 하므로 실행자가 `K.roomCodes` 로 옮겨 주면 좋다.
2. **탈퇴의 나머지**: Firebase 인증 기록(구글 이메일 등) 삭제는 Identity Toolkit Admin API(accounts:delete)를 서비스 계정으로 불러야 하는데 gcp.js 에 없다. 수업 자료(class_lessons, 하위 모음)와 반 하위 모음 가운데 notices, tasks, dm 은 정리 작업(줄 G)이 주인 없는 반 기준으로 지워야 한다. 설계서 5-1 의 "탈퇴하면 인증 기록까지 지움"은 아직 다 못 지킨다.
3. **토큰 취소 확인 없음**: 공개 인증서 방식이라 구글 계정에서 로그아웃해도 ID 토큰 만료(최대 1시간)까지는 교사 API 가 열린다. 서비스 계정 Admin API 의 tokensValidAfterTime 확인은 하지 않았다.
4. 동의 기록 문서는 class_teachers/{uid}. 규칙(줄 G)은 그 교사만 읽게 해야 하는데, 교사 맞춤 토큰은 반마다라 uid 가 cl_ 이다. 교사가 화면에서 자기 동의 기록을 직접 읽을 일은 없으니 규칙은 아예 막아도 된다(서버만 읽음).
5. 커밋하지 않았다.
