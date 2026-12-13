# 1단계 작업 줄 D 보고 — 판서 저장과 도형

## 만든 것
| 파일 | 내용 |
|---|---|
| public/shapes.js | 서버와 화면이 함께 쓰는 규칙(ES 모듈). 펜, 형광펜, 도형 6종(line, arrow, rect, ellipse, tri, poly) 검사 cleanStroke, 꼭짓점 shapePoints, 정형 constrain(정사각형, 정원, 15도), 모눈 snap, 넓이 shapeArea(도형 과제 채점용). 색은 쭘과 같은 펜 3색, 형광펜 3색 |
| lib/shapes.js | 서버용. `require('../public/shapes.js')`(Node 22 의 require(esm))로 같은 파일을 쓴다 |
| lib/strokes.js | 판서 라우터 `createRouter({ fb, redis, auth, lessonGuard, now })` |
| public/draw.js | 화면 판서 모듈 `createBoard(...)`, 보내기 도우미 `makeSender(postJson, lid, {mine})` |
| tests/strokes.test.js | 시험 11개 |

## 라우트(`/api` 아래)
| 경로 | 누가 | 하는 일 |
|---|---|---|
| POST /lessons/:lid/strokes | 교사, 학생 | body `{strokes:[...], mine}`. 한 번에 1~20선, 초당 3번. 학생은 수업 mode 가 shared 면 함께 쪽, mine 이면 자기 sid 쪽. 교사는 함께 쪽만 |
| DELETE /lessons/:lid/strokes/:id | 교사, 학생 | 학생은 자기 선만(`?mine=1` 이면 각자 쪽). 교사는 `?sid=` 로 학생 각자 쪽 선도 |
| POST /lessons/:lid/pages/:page/clear | 교사, 학생 | 쪽 지우기(epoch 올림, 옛 선 500개까지 바로 지움). 학생은 자기 각자 쪽만, 교사는 함께 쪽 또는 body.sid |
| POST /lessons/:lid/show | 교사 | body `{sid, page}`. 그 학생 쪽 지금 세대 선을 shown 에 사본(300개 상한), 옛 사본 지움 |
| DELETE /lessons/:lid/show | 교사 | 띄운 사본 지우기 |

누가 보냈는지는 헤더로 가른다: `X-Class-Pass`(실제) 또는 `X-Test-Student`(시험)가 있으면 auth.student(), 없으면 auth.teacher() 뒤 반 주인 확인.

## 장부(Redis, 원자 Lua, lib/strokes.js 안)
- `class:strokes:<lid>:count` 해시: all(수업 전체), `<scope>/p<page>`(쪽 개수), `@e`(지우기 세대)
- `class:strokes:<lid>:person` 해시: `<scope>/p<page>#<epoch>|<who>`
- scope 는 shared 또는 학생 sid 라 **함께와 각자 장부가 나뉜다**(D-01-6). 상한: 함께 쪽 2,000, 함께 쪽 학생 한 명 300, 각자 쪽 300, 수업 2만. 교사는 사람 상한 없음
- 저장 실패 때 되돌림, 선 하나 지우기 때 쪽과 전체에서 뺌(사람 몫은 쭘처럼 돌려주지 않음), 쪽 지우기 때 그 쪽 세대 장부 초기화

## 시험
`node --test tests/strokes.test.js` 11개 통과(전체 `node --test tests/*.test.js` 61개 통과, 다른 줄 시험 포함). 도형 검사 6종과 거절 14가지, 정형과 모눈과 넓이, 함께와 각자 저장, 익명(by 는 T 또는 n번호), 다른 반과 남의 반 교사 거절, 판서 잠금, 닫힌 수업 거절과 장부 무변화, 각자 쪽 300 번호별, 함께 쪽 학생 300과 교사 무제한, 초당 3번, 쪽 지우기와 옛 epoch 거절, 선 지우기 권한, 띄우기 사본과 원본 보존.

## 실행자가 server.js 에 붙이는 법
```js
const { assertLessonWritable } = require('./lib/lessons');   // 줄 C
app.use('/api', require('./lib/strokes').createRouter({ fb, redis, auth, lessonGuard: assertLessonWritable }));
```
`lessonGuard(fb, lid, rid, now)` 는 쓸 수 없으면 ClassError 를 던지고, 쓸 수 있으면 수업 문서를 돌려주길 기대한다(돌려주지 않으면 fb.get 한 값을 씀). 저장 트랜잭션 안에서도 status live, closeAt, 잠금, 모드를 다시 확인한다.

## 다른 줄에 알릴 것
- **줄 G(규칙, 정리)**: 설계서 6장에 없는 경로 둘을 새로 썼다. 쪽 지우기 세대 `class_lessons/{lid}/pages/p{n}`(모두 읽기)와 `class_lessons/{lid}/mine/{sid}/pages/p{n}`(교사와 그 sid). 규칙과 정리 작업에 넣어야 한다. 쪽 지우기는 옛 선을 500개까지만 바로 지우므로 남은 옛 epoch 선(page 같고 epoch 작음)도 정리 작업이 지워야 한다.
- **줄 C(lessons)**: 띄우기 표시(shownSid)는 수업 상태 바꾸기에서 적어 달라. 판서 라우터는 shown 사본만 만든다. 수업 문서의 mode('shared'|'mine')와 locks.draw 를 그대로 읽는다.
- **줄 F(화면)**: `createBoard({canvas, send: makeSender(postJson, lid, {mine}), page, epoch, aspect})` 후 구독 결과를 `setStrokes()` 로 넘긴다. postJson 은 실패 때 status 를 붙여 던지면 된다(네트워크 오류만 다시 보냄). 학생은 각자 그리기면 `mine/{sid}/strokes`, 띄운 것은 `shown` 을 구독.
- **실행자**: public 의 .js 가 typeless 라 Node 가 경고를 낸다(MODULE_TYPELESS_PACKAGE_JSON). `public/package.json` 에 `{"type":"module"}` 를 두면 없어진다(내 줄 파일이 아니라 두지 않음).

## 미룬 것
- 쪽 묶음 문서(설계서 8장 읽기 줄이기)는 2단계. 선 문서 모양(page, epoch, at)은 묶음으로 합치기 쉽게 그대로 두었다.
- 화면 draw.js 는 브라우저에서 돌려 보지 않았다(문법과 모듈 읽기만 확인). 줄 F 화면에 붙인 뒤 Playwright 로 확인해야 한다.
