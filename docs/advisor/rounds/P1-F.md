# 1단계 작업 줄 F(화면) 보고

## 만든 파일(이 줄만)
| 파일 | 하는 일 |
|---|---|
| public/index.html | 껍데기. Pretendard(CDN), style.css, QR vendor(classic script), app.js(모듈) |
| public/style.css | DESIGN.md 토큰을 11-1 대로: Action Blue 하나, 그림자와 그러데이션 없음, 모서리 8/18/알약, 굵기 400과 600, 누르면 0.95배. 학생(.kid) 본문 20px, 단추 56px. 코드 카드 A4 인쇄(2열) |
| public/ui.js | h(요소 만들기), toast, show, topRight, kstText, errText |
| public/app.js | 첫 화면(학생과 교사 갈림), 주소 #code= 처리(주소창에서 지움), 저장된 출입증이면 학생 이어 들어가기, #teacher |
| public/api.js | 서버 호출과 Firebase. 기본 앱(구글 로그인) + 'class' 앱(맞춤 토큰, inMemory, DB zzoom, 오프라인 저장 끔). 교사 API 는 Authorization: Bearer 구글 ID 토큰, 학생 API 는 X-Class-Pass. 50분 갱신, 429 는 Retry-After 와 1~5초 흩뜨려 한 번 더. 출입증은 sessionStorage 기본, personalDevices 반만 localStorage |
| public/consent.js | 동의 화면. 설계서 5-1 표 다섯 줄 그대로, CONSENT_VER=1. 체크해야 로그인 단추가 눌림 |
| public/teacher.js | 동의, 구글 로그인(signInWithPopup, 실패 이유별 안내 후 다시 누르기), 화면 이름, 내 반 목록(학생 칸 합계 30 표시와 막기), 반 만들기, 코드 카드 인쇄(QR), 학생 코드 관리(새로 뽑기, 넘기기, 내보내기, 막힘 풀기), 수업 열기, 탈퇴 |
| public/student.js | 코드 입장(4자리씩 끊어 표시, 붙여넣기, 없는 글자 0 1 O I L 안내), 처음 별명, 막힘이면 풀리는 시각, 내보내짐 화면, 수업 기다리기(15초마다 refresh), 수업 끝남, 나가기 |
| public/lesson.js | 수업 화면 틀(교사와 학생 공용). 위 통제 막대(교사: 모두 주목, 판서 잠금, 함께와 각자 바꾸기, 수업 닫기 / 학생: 번호, 나가기), 가운데 판서 자리, 오른쪽 좌석표 자리(교사). 수업 문서 구독, 주목 덮개, 읽기가 막히면(permission-denied) 학생은 서버에 물어 내보내짐과 수업 끝남을 가름 |
| public/qr.js | vendor QR 로 SVG 만들기, 카드 주소 `/#code=XXXXXXXX` |
| public/vendor/qrcode-generator-1.4.4/qrcode.js, LICENSE | MIT, Kazuhiko Arase. npm 1.4.4 원본 그대로, 바깥 통신 없음 확인 |

계약 표에 없던 ui.js, lesson.js, qr.js, vendor QR 을 이 줄 안에서 더했다(다른 줄 파일과 겹치지 않음).

## 점검
- 모든 public/*.js 를 `node --experimental-default-type=module --check` 로 문법 점검, 오류 0(점검이 오류를 잡는지 일부러 틀린 파일로 확인함).
- 브라우저에서 실제로 열어 보지는 못했다(서버 라우트와 /api/config 가 아직 없음). 통합 뒤 브라우저 시험 필요.

## 실행자가 맞출 것(통합)
1. **GET /api/config** 를 server.js 에 더해야 한다: `{apiKey, authDomain, projectId, appId, storageBucket, messagingSenderId}`(Vercel 환경변수 FIREBASE_* 6개).
2. **응답 모양 가정**(줄 B, C 와 맞출 것):
   - POST /teacher/session: `{ teacher: {name, consentVer} | null, rooms: [{rid, name, seats, liveLid?}] }`, 401 이면 다시 로그인
   - POST /teacher/consent `{ver, name}`, POST /rooms `{name, seats}` 에서 `{ room:{rid,name,seats}, codes:[{no, code}] }`(code 는 8자 원문)
   - reissue, reassign: `{ code }`, kick: `{ blockedUntil }`
   - POST /rooms/:rid/lessons: `{ lesson: {lid, closeAt} }`, POST /rooms/:rid/teacher `{lid?}`: `{ token, until }`
   - POST /lessons/:lid/state: 교사 패치 `{attention}`, `{locks:{draw}}`, `{mode:'shared'|'mine'}`, 닫기는 `{status:'ended'}`
   - POST /join `{code, nick?}`: `{ pass, rid, no, nick, personalDevices, token, until, lid? }`. 오류 코드: bad_code(400), blocked(403, blockedUntil), nick_required(409, 처음 입장), rate_limited(429 + Retry-After)
   - POST /refresh: 학생은 X-Class-Pass, 교사는 Bearer + `{rid, lid?}`. `{ token, until, lid? }`(lid = 진행 중 수업). 내보내졌으면 오류 코드 kicked 또는 pass_revoked, 막혔으면 blocked + blockedUntil
3. **판서와 좌석표 끼우기**: lesson.js 는 `./draw.js`, `./seats.js` 를 동적으로 불러 `mount(el, ctx)`(또는 default)를 부른다. 지금 줄 D 의 draw.js 는 createBoard/makeSender, 줄 E 의 seats.js 는 renderSeats/startHeartbeat 를 내보내고 mount 가 없어 자리에 "준비 중"이 뜬다. 두 줄에 mount 를 더하게 하거나, 실행자가 lesson.js 의 plug 를 어댑터로 바꾼다. ctx = `{ role, rid, lid, no, sid, lesson, api, onLesson(fn) }`.
4. 학생이 수업 열림을 알 길: 학생은 권한 문서를 못 읽으므로 기다리는 동안 15초마다 /refresh 로 lid 를 묻는다. 반 문서(class_rooms/{rid})에 liveLid 를 함께 적으면 구독으로 바꿀 수 있다(서버 줄 C 결정).

## 막힌 점, 남은 것
- 동의 문구는 실행자 원고라 사용자 확인 필요(설계서 5-1).
- 손들기와 채팅 자리는 문구만 두었다(1단계 범위 밖).
- 화면 문구 일부에 confirm 창을 썼다(코드 카드 닫기, 내보내기 등). 나중에 앱 안 대화 상자로 바꿀 수 있다.
