# 작업 줄 A 보고 — 자료 변환(C-T03-1)

커밋하지 않았다. 운영 저장소에 자료를 올리지 않았다.

## 만든 것
| 파일 | 내용 |
|---|---|
| public/convert/*.js(9개) | AIroom public/zzoom/convert/ 사본. 수업용으로 바꾼 점: 한 쪽 1 MiB, 미리보기 64 KiB(계약 값), 품질 단계 더 세밀하게, **한 쪽이 실패해도 문서를 멈추지 않고 그 쪽만 failed 로 표시**(취소, 시한, 글꼴 받기 실패 같은 것은 그대로 멈춤), 모든 쪽이 실패하면 EMPTY_DOCUMENT |
| public/vendor/pdfjs-dist-6.5.438/, silurus-ooxml-0.90.2/, manifest.json | 쭘과 같은 고정본과 허가서(LICENSE). 해시를 manifest 와 대조하는 시험을 둠 |
| public/material-upload.js | 교사 화면 모듈 `mountMaterialUpload(el, {lid, api, onDone})`. 파일 고르기와 끌어 놓기, 진행 막대와 멈추기, 쪽 미리보기, 쪽 빼기, 사각형 가리기(가린 뒤 다시 그림으로, 다시 가리기와 되돌리기), "이름, 얼굴, 연락처 확인" 체크 뒤에만 올리기, 쪽마다 다시 시도(물러남) |
| tests/convert.test.js | 순수 부분 8개(크기, 품질 낮추기, 쪽 목록 번호, 가리기 좌표, 다시 시도, 한도 값, 실패한 쪽, vendor 해시) |

원본 파일과 가리기 전 그림은 서버로 가지 않는다(가리기 전 그림은 다시 가리기용으로 기기 메모리에만). Solar 와 OCR 은 부르지 않는다(D-T03-3).

## 확인(실제 브라우저, 저장소 밖 시험용 화면, Playwright)
- PDF 3쪽(한글): 1414×2000 WebP, 쪽당 약 10KB, 1.3초
- PNG 2600×1400: 2000×1077 로 줄임
- HWPX(AIroom 허가원 서식 1쪽): 1414×2000, 76KB, 9.6초(글꼴 받기 포함)
- PPTX(python-pptx 로 만든 2쪽): 2000×1500, 2.9초
- 가리기: 칠한 자리 픽셀이 완전 검정(0,0,0), 밖은 그대로, 다시 만든 미리보기도 64 KiB 안
- 올리기 흐름(가짜 api): 3쪽 중 1쪽 빼면 createAsset pages 2, uploadPage 쪽과 미리보기 각 2번, finishAsset, onDone 호출. 확인 체크 전에는 올리기 단추가 눌리지 않음
- 콘솔 오류 0

전체 시험(SKIP_EMULATOR=1): 224 통과, 1 실패, 1 건너뜀. 실패 1개는 줄 C 가 작업 중인 tests/plan.test.js("두 번 누르기와 늦은 요청")로 이 줄 파일과 무관. 이 줄 시험 8개와 화면 문법 시험은 모두 통과.

## 통합 담당과 다른 줄에 바라는 것
- api.js: `createAsset(lid, {name, pages, kind})` 가 `{assetId}` 를, `uploadPage(lid, assetId, n, blob, thumb)` 가 `PUT .../pages/:n`(thumb 이면 `?thumb=1`)로 image/webp 몸을, `finishAsset(lid, assetId)`. 오류 객체에 `status` 가 있어야 4xx 를 다시 시도하지 않는다
- createAsset 은 다시 시도될 수 있다(응답만 끊긴 경우 빈 자료가 하나 남을 수 있음). 서버 줄 B 나 정리 작업 F 가 'uploading' 인 채 남은 자료를 지우면 된다
- 화면 줄 G(style.css): 새 클래스 mu, mu-drop(over), mu-file, mu-hint, mu-progress, mu-status, mu-grid, mu-page(failed, excluded), mu-thumb, mu-thumb-failed, mu-cap, mu-err, mu-tag, mu-footer, mu-mask, mu-mask-canvas, mu-mask-wrap. 가리기 창은 dialog 요소
- 외부 주소: PDF 본체(pdf.min.mjs), rhwp, Noto 글꼴은 쭘과 같이 jsDelivr/unpkg 에서 해시 확인 뒤 받는다. 감사 B 가 낮음으로 적은 것과 같은 사안. 학교망에서 막히면 이 파일들도 같은 출처로 옮겨야 한다

## 남은 것과 못 한 것
- HWP(옛 형식)와 세로 슬라이드, 스캔 PDF 는 시험 파일이 없어 돌리지 않았다(HWPX 와 같은 rhwp 경로)
- 크롬북에서 큰 문서(100쪽 이상) 시간과 메모리는 못 쟀다
