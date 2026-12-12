# 초기 앱(MVP) 병렬 작업 계약 — 아스트라 T03 실행

기준: docs/MVP.md(사용자 결정: 초기 앱 먼저, 촘촘한 검수는 그 뒤), docs/advisor/rounds/T03-advisor.md(D-T03-1~6), docs/DESIGN.md, docs/advisor/PHASE1-CONTRACT.md(모듈 모양 createRouter({fb, redis, auth, lessonGuard, now, env}), auth 모양, fake-auth). 브랜치 feat/phase1. **자기 줄 파일만.** 커밋, 푸시, 배포, 규칙 게시 금지. 공통 파일(server.js, public/api.js, lib/shared/* 중 계약에 없는 것)은 통합 담당만. 운영 저장소에 시험 자료를 올리지 말 것(가짜 저장소와 에뮬레이터만). 퀴즈와 과제는 CLASS_FEATURES 로 기본 꺼짐(통합 담당이 처리함).

## 공통 계약(통합 담당 확정)
### 자료(쪽 그림)
- Storage 경로: `class/{rid}/{lid}/{assetId}/p{n}.webp`(원본 쪽), `class/{rid}/{lid}/{assetId}/t{n}.webp`(미리보기 320px). assetId = `a` + 12자(newId 꼴). 교체는 새 assetId, 덮어쓰기 금지.
- 클라이언트의 Storage 직접 읽기와 쓰기는 없다. 서버만 쓰고 읽는다(lib/shared/storage.js: put(path, buf, contentType), get(path) → Buffer|null, remove(prefix)). 서비스 계정 토큰은 gcp.js 의 것을 재사용.
- 서버 경로(lib/materials.js):
  - `POST /lessons/:lid/assets` 교사: {name, pages(1~200), kind:'pdf'|'image'|'pptx'|'hwp'|'hwpx'} 로 assetId 발급, 문서 class_lessons/{lid}/assets/{assetId} = {name, pages, kind, status:'uploading', got:[], at}
  - `PUT /lessons/:lid/assets/:assetId/pages/:n` 교사: 몸 image/webp 원본(최대 1 MiB), 실제 WebP 머리 확인(RIFF....WEBP), 긴 변 2000px 이하 확인. `?thumb=1` 이면 미리보기(최대 64 KiB, 긴 변 320 이하).
  - `POST /lessons/:lid/assets/:assetId/done` 교사: 모든 쪽이 왔는지 확인 뒤 status 'ready'.
  - `GET /lessons/:lid/pages/:pageNo` 교사와 학생: 학생은 출입증(ver, sid), liveLid 일치, 종료 시각, **그 쪽이 공개된 쪽(lesson.revealed 안)** 일 때만. 응답 Cache-Control: private, no-store. 교사는 모든 쪽(교사 토큰과 주인 확인). `?thumb=1` 은 교사만.
- 수업당 쪽 200, 원본 파일은 교사 기기에서만(서버로 원본 안 보냄).

### 수업 순서와 진행(lib/plan.js, lib/lessons.js)
- `class_lessons/{lid}/plan/main` 교사만: {items:[{id, kind:'page', assetId, n, pageNo} | {id, kind:'question', qid}], ver, nextPageNo}. **pageNo 는 쪽 항목을 처음 넣을 때 nextPageNo 에서 받아 영원히 고정**(1부터, 다시 쓰지 않음). 판서 쪽 번호와 지우기 세대는 이 pageNo 를 쓴다. 순서 배열 위치를 쪽 번호로 쓰지 않는다.
- 학생에게 보이는 현재 상태는 수업 문서 class_lessons/{lid} 에: `step = {id, kind, pageNo, qid}`, `stepVer`(숫자), `revealed`(공개한 pageNo 배열, 최대 200). 기존 `page` 필드는 step.pageNo 와 같게 유지(옛 화면 호환).
- `POST /lessons/:lid/plan` 교사: 순서 편집(넣기, 빼기, 옮기기) {op, ...,baseVer} 트랜잭션.
- `POST /lessons/:lid/step` 교사: {stepId, baseVer(=현재 stepVer)} 트랜잭션. 다르면 409 stale_step. 다음 단계가 질문이면 질문 출제(lib/polls 의 publish 도우미 호출), 앞 단계 질문은 접수 닫기. 뒤로 가도 질문 자동 재출제 없음.

### 질문(lib/polls.js 확장, public/question.js)
- 준비한 질문: `class_lessons/{lid}/drafts/{qid}` 교사만 {kind:'choice'|'ox'|'short', text, options}. 출제 때 polls/{pid} 로(학생 읽기). 기존 '만들자마자 공개' 경로는 '바로 출제'로 남긴다.
- 짧은 답 원문은 교사만 먼저, 학생 전체에는 교사가 고른 것만 공개(D-T03-5).
- 채점 문항(퀴즈)은 초기 앱에서 끔.

### 규칙(rules/, 로컬 검증만)
- class_lessons 아래 plan, assets, drafts 는 교사만 읽기. 학생은 못 읽음. 수업 문서의 step, revealed 는 기존 규칙으로 읽힘.
- Storage: storage.rules 의 notZz 에 class 제외 + `match /class/{all=**} { allow read, write: if false; }`(서버만). 합본은 만들되 게시는 사용자 승인 뒤.

## 작업 줄(T03 명령 그대로, 파일 소유)
| 줄 | 파일 | 일 |
|---|---|---|
| A 자료 변환 | public/convert/*, public/material-upload.js, tests/convert.test.js | C-T03-1 교사 브라우저에서 다섯 형식을 WebP 쪽 그림과 미리보기로. AIroom public/zzoom/convert/, vendor(pdfjs, rhwp, silurus-ooxml) 에서 필요한 만큼 복사(허가서 유지). 쪽 미리보기에서 쪽 빼기와 가리기(사각형 칠하기 뒤 다시 그림으로). 업로드는 api.js 에 통합 담당이 줄 uploadPage(lid, assetId, n, blob, thumb) 를 가정 |
| B 파일 서버 | lib/materials.js, lib/shared/storage.js, tests/materials.test.js, tests/fakes/fake-storage.js | C-T03-2 위 서버 경로 4개, 권한 확인, 시험(다른 반, 퇴장, 종료, 미공개 쪽, 크기, 가짜 WebP 거절) |
| C 수업 진행 | lib/lessons.js, lib/plan.js, tests/plan.test.js, tests/lessons.test.js | C-T03-3 순서 편집과 단계 전환, revealed, 중복 진행과 늦은 요청과 재접속 시험 |
| D 자료와 판서 | public/lesson.js, public/draw.js, lib/strokes.js, tests/board.test.js, tests/strokes.test.js | C-T03-4 쪽 그림을 바탕에 깔고 쪽별 비율, 판서 쪽 번호는 step.pageNo, 다른 쪽에 학생 판서가 겹치지 않게, AUD-F F-7(재시도 물러남), F-8(구독 겹침) 고침 |
| E 질문 | lib/polls.js, public/polls.js, public/question.js, tests/polls.test.js | C-T03-5 준비와 출제 분리, 마감과 공개, 짧은 답 교사 선택 공개, AUD-C 낮음(짧은 답 Upstash 해석, hset 과 expire 원자) 고침 |
| F 권한과 정리 | rules/*, lib/purge.js, tests/phase2-rules.test.js, tests/purge.test.js | C-T03-6 규칙 합본(로컬 검증), Storage 수정안 합본, 정리 작업에 class/ 파일과 plan, assets, drafts, 중단된 업로드, T2-L 원표 틈 |
| G 화면 | public/teacher.js, public/student.js, public/style.css, public/index.html | C-T03-7 교사: 수업 열기 뒤 자료 올리기와 순서 만들기, 진행 단추(다음, 이전, 질문 띄우기). 학생: 현재 쪽 그림과 질문 응답. 쉬운 글, 큰 단추 |
| 통합 | server.js, public/api.js, docs | 라우터 연결, api 도우미(uploadPage, createAsset, finishAsset, pageUrl, planEdit, step, draft), 통합 시험, 미리보기 실측 |

끝나는 기준: 자기 시험 통과, `node --test tests/*.test.js` 를 깨지 않음, 보고서 docs/advisor/rounds/M1-<줄>.md(붙이는 법 포함), 3줄 보고.
