# 작업 줄 B (C-Q01-2) 조사 결과: 수업 자료에서 글 뽑기

조사일 2026-12-12, 실행자(Claude Opus). 조사만 했고 설치, 코드, 커밋은 하지 않았다.

**사용자 결정(어드바이저 Q-Q01-1 답)**: 교사가 넣은 수업 자료(글, 파일, 사진)에서 글을 뽑는다. OCR 은 글이 정말 없을 때만 쓰고, 그때 Upstage(Solar) API 를 연동한다. 교사 수업 자료를 OCR 하려고 외부로 보내는 것은 사용자가 허용했다. 학생 자료는 보내지 않는다. 따라서 7-5절의 "원본 외부 전송 금지"는 학생 자료에만 적용하고, 교사 수업 자료의 OCR 은 예외로 7-6절에 적는다.

## 1. 결론 먼저

| 자료 | 글 뽑기(1순위, 무료, 브라우저) | 글이 없을 때(2순위) |
|---|---|---|
| 글 붙여넣기 | 그대로 | 해당 없음 |
| PDF | pdf.js `getTextContent()` | 그 쪽만 Upstage OCR |
| HWPX | JSZip 으로 `Contents/section*.xml` 의 `<hp:t>` | 거의 없음(글이 XML 에 있음). 그림만 있는 쪽은 Upstage OCR |
| HWP 5.x | @rhwp/core `getPageText(쪽)` | 그 쪽만 Upstage OCR |
| PPTX | JSZip 으로 `ppt/slides/slide*.xml` 의 `<a:t>`(발표자 노트 `notesSlide*.xml` 도) | 그 슬라이드만 Upstage OCR |
| 사진 | 없음(그림) | 바로 Upstage OCR |

- **어디서**: 글 뽑기는 **브라우저**에서 한다. Vercel 함수는 요청 본문이 기본 4.5MB 까지라(유체 컴퓨팅을 켜면 20MiB) 큰 PDF 와 한/글 파일을 서버로 올리기 어렵고, 쭘이 이미 같은 라이브러리를 브라우저에서 쓰고 있다. 서버로는 **뽑은 글만**(Solar 문항 만들기용), OCR 이 필요한 **그 쪽 그림만** 보낸다.
- **OCR**: 1순위는 Upstage Document OCR(사용자 결정). tesseract.js(kor)는 Upstage 가 응답하지 않을 때의 대체로만 둔다.
- **HWP 는 hwp.js 가 아니라 @rhwp/core** 를 쓴다(2장). 어드바이저 D-Q01-4 의 "hwp.js 우선 조사"는 rhwp 로 바꾸기를 제안한다.

## 2. 형식별 라이브러리 비교

| 형식 | 후보 | 허가서 | 유지 상태 | 비고 |
|---|---|---|---|---|
| PDF | pdfjs-dist | Apache-2.0 | 활발(쭘이 6.5.438 을 같은 출처로 고정 배포, `AIroom/public/zzoom/vendor/pdfjs-dist-6.5.438/`) | 글 층이 있으면 정확. 한글 PDF 는 cMap 필요(쭘 배포본에 포함) |
| HWPX | JSZip + 정규식 또는 DOMParser | MIT 또는 GPLv3 중 선택(JSZip) | 활발 | AIroom 가정통신문 번역기 `public/lib/translate-hwpx.js:103 extract()` 가 이미 `<hp:t>` 를 섹션별로 뽑는다(같은 run 합치기 `mergeHwpxRuns` 포함). 그대로 옮겨 쓸 수 있다 |
| HWP 5.x | **@rhwp/core** 0.9.2 | MIT(의존 크레이트도 MIT, Apache-2.0, BSD-3 호환) | 매우 활발(6일 전 배포, 29판) | `HwpDocument.getPageText(page_index)`("쪽 하나의 글, 웹한글컨트롤 GetPageText") 가 있다. 쭘이 0.9.1 을 이미 같은 방식으로 받아 쓴다(`AIroom/public/zzoom/convert/hwp.js`, `vendor.js:17`). 0.9.1 에도 getPageText 있음(타입 정의 확인). WASM 약 29MB, 첫 적재가 무겁다. `measureTextWidth`(canvas) 가 필요해 **브라우저 전용**으로 본다. HWPX 도 같은 API 로 읽을 수 있다 |
| HWP 5.x | hwp.js(hahnlee) | 저장소 표기 확인 필요(README 에 허가서 배지 없음) | 마지막 커밋 약 2년 전 | 뷰어 중심, 유지가 멈춰 있어 택하지 않는다 |
| HWP 5.x | hwpers, agent-hwp(Rust) | MIT 또는 Apache-2.0 | 활발 | 브라우저 묶음이 없어 추가 빌드가 필요. 택하지 않는다 |
| PPTX | JSZip + `<a:t>` | 위와 같음 | 활발 | 쭘은 그림 변환에 @silurus/ooxml(MIT, 0.90.2)을 쓰지만 글 뽑기는 XML 이 더 단순하고 가볍다 |

**한글 표 처리**: 표 안 글은 HWPX 에서 `<hp:tbl>` 안의 `<hp:t>` 로, rhwp 는 쪽 글에 섞여 나온다. 퀴즈 원문으로는 칸 경계를 줄바꿈이나 탭으로만 남겨도 충분하다. 다만 rhwp `getPageText` 의 표 안 글 순서는 **미확인**(시험 문서로 확인 필요, 아래 5장).

## 3. 브라우저와 서버

| 항목 | 브라우저 | Vercel 서버(Node 22, icn1) |
|---|---|---|
| 파일 크기 | 제한 없음(기기 메모리) | 요청 본문 4.5MB 기본, 유체 컴퓨팅 켜면 20MiB([Vercel 함수 한도](https://vercel.com/docs/functions/limitations)) |
| 시간 | 제한 없음, 화면에 진행 표시 | Hobby 최대 300초([Vercel 한도](https://vercel.com/docs/limits)) |
| rhwp | 된다(쭘에서 실증) | canvas 글자 폭 측정이 없어 그대로는 안 됨 |
| pdf.js | 된다 | 된다(AIroom package.json 에 pdfjs-dist 있음) |
| 비용 | 없음 | 함수 호출과 CPU(팀 한도 공유) |

그래서 **브라우저에서 뽑고 서버에는 글만** 보낸다. 서버는 받은 글의 길이 상한(예: 3만 자)과 개인정보 꼴 지우기만 한다. OCR 할 쪽은 브라우저가 그 쪽만 그림(PNG, 긴 변 2,000px 안팎)으로 그려 서버에 보내고, 서버가 Upstage 로 넘긴다(열쇠는 서버에만). 한 장이 4.5MB 를 넘지 않게 브라우저에서 줄인다.

## 4. OCR: Upstage 와 tesseract.js

| 항목 | Upstage Document OCR | tesseract.js 5(kor) |
|---|---|---|
| 받는 형식 | JPEG, PNG, BMP, TIFF, HEIC, WEBP, PDF, DOC, DOCX, PPT, PPTX, XLS, XLSX, CSV, TSV, **HWP, HWPX**, 최대 100MB([Upstage OCR 문서](https://console.upstage.ai/docs/capabilities/parse/document-ocr)) | 그림만 |
| 한글 품질 | 한국 회사 모델, 교과서와 학습지 같은 인쇄물에 강하다고 안내(실측 미확인) | 인쇄체는 쓸 만하나 작은 글씨, 세로 배치, 그림 속 글에서 틀림이 잦다(AIroom 연수 챙김이 경험, 실측 수치 없음) |
| 비용 | Document Parse Standard 1,000쪽당 10달러(쪽당 1센트), Enhanced 30달러(제3자 정리, 2026-11-09 확인, [activepieces 정리](https://www.activepieces.com/blog/upstage-api-pricing-all-models-and-costs-2026)). Document OCR 단독 단가는 **미확인**(공식 가격표로 확인 필요) | 없음 |
| 속도 | 동기 호출 최대 100쪽, 비동기 2,000쪽([Document Parse 문서](https://console.upstage.ai/docs/capabilities/parse/document-parsing)) | 쪽당 수 초~수십 초(기기 성능에 따라), 언어 자료 약 10MB 첫 적재 |
| 개인정보 | 외부 전송(교사 수업 자료만, 사용자 허용) | 기기 안에서 끝남 |
| AIroom 선례 | 없음 | 연수 챙김이: pdf.js 로 글 뽑고 15자 미만이면 tesseract.js(kor) OCR(`AIroom/public/index.html` ttRunOcr, 5645~5790행) |

**제안**: OCR 은 Upstage Document OCR 하나로 하고(사용자 결정), Upstage 가 실패하면 tesseract.js 로 한 번 더 해 볼지 교사에게 묻는다. Document Parse(구조화)는 퀴즈에 필요한 것이 표 구조가 아니라 글이라 쓰지 않는다. 다만 HWP 를 rhwp 가 못 여는 경우(손상, 암호, 옛 HWP 3)에는 Upstage 가 HWP 를 직접 받으므로 그 파일만 Document Parse 나 OCR 로 보내는 대체 길을 둔다.

## 5. "글 없음" 판정과 "뽑기 실패" 구분

어드바이저 D-Q01-4("추출 실패를 글 없음으로 처리하지 않는다")에 맞춘 판정표.

| 상태 | 판정 방법 | 처리 |
|---|---|---|
| 뽑기 실패 | 라이브러리가 예외를 냄(암호 PDF, 손상 파일, rhwp 적재 실패, 지원 안 하는 형식) | OCR 하지 않는다. 교사에게 "이 파일은 읽지 못했어요"와 까닭을 보여 주고, 다른 형식으로 저장하거나 글을 붙여 넣게 한다. HWP 는 위 대체 길(Upstage 직접)을 고르게 한다 |
| 글 없음(그 쪽) | 뽑기는 성공했는데 그 쪽의 공백 뺀 글자가 **20자 미만**이고, 그 쪽에 그림이 있다(pdf.js `getOperatorList` 의 그림 그리기, HWPX/PPTX 의 그림 개체, rhwp 쪽 그림 키 `getPageSourceImageKeys`) | 그 쪽만 OCR 후보로 표시. **교사가 OCR 하기를 눌러야** 보낸다(자동 아님, D-Q01-4 기각 반영) |
| 빈 쪽 | 글 20자 미만이고 그림도 없음 | 건너뜀(OCR 하지 않음) |
| 글 짧음 | 문서 전체 글이 200자 미만 | 교사 확인 대상으로 표시("문항을 만들기에 글이 적어요") |
| 글 깨짐 | 뽑은 글 가운데 대체 문자(U+FFFD)나 한글이 아닌 사설 영역 문자가 30% 넘음(글꼴이 박힌 PDF 에서 생김) | 글 없음과 같이 OCR 후보로 표시 |

20자 기준은 쪽 번호와 머리말만 있는 쪽을 거르려는 값이다. 연수 챙김이는 문서 전체 15자 기준을 썼다. 실제 교과서 PDF 와 학습지로 기준을 재어 정한다.

## 6. 미확인 사항과 시험 거리

1. Upstage Document OCR 의 공식 쪽당 단가와 무료 사용량, 자료 보관 정책(공식 가격표와 약관 확인 필요, 작업 줄 A 와 겹침)
2. rhwp `getPageText` 의 표 안 글 순서와 글상자, 각주 포함 여부(시험 HWP 3종: 표 많은 학습지, 글상자 많은 안내문, 수식 있는 수학 학습지)
3. pdf.js 의 한글 교과서 PDF 글 층 품질(글자가 한 자씩 떨어지거나 순서가 뒤섞이는지)
4. 쭘 배포본(rhwp 0.9.1, pdfjs 6.5.438)을 이 저장소로 옮길 때 같은 출처 고정 배포와 sha256 확인을 그대로 가져올지(쭘 `vendor/manifest.json` 방식)
5. 브라우저에서 OCR 할 쪽 그림을 몇 px 로 그릴지(품질과 4.5MB 상한 사이)
