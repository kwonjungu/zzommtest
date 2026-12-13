# 작업 줄 A (C-Q01-1) 결과: Upstage Solar 공식 문서 확인

조사일 2026-12-12. 실행자(Claude Opus). 공식 문서(console.upstage.ai/docs)만 근거로 삼았고, 다른 곳의 값은 참고로만 적었다. 코드 작성, 설치, 호출 시험은 하지 않았다.

## 1. 모델

| 항목 | solar-pro-4 | solar-mini-4-5 |
|---|---|---|
| 지금 별칭이 가리키는 판 | solar-pro-4-260806(2026-08-06 출시) | solar-mini-4-5-261203(2026-12-03 출시) |
| 문맥 길이 | 512K | 512K |
| 최대 출력 | 128K 토큰 | 128K 토큰 |
| 한국어 | 입력과 출력 모두 지원 | 지원(모델 페이지 문구 "fluent Korean" 은 Mini 4 기준) |
| 구조화 출력(json_schema) | 지원 | 지원(Responses API 도 Pro 4 와 Mini 4.5 에서 됨) |
| 추론(reasoning) | 기본 꺼짐. reasoning_effort 를 low 이상으로 줄 때만 켜짐 | 같은 규칙 |
| 요금(100만 토큰당) | 입력 0.15달러, 출력 0.60달러, 캐시 입력 0.03달러(할인 중). 정가는 0.30, 1.20, 0.06 | **미확인**(모델 페이지에 가격 칸이 비어 보임) |

근거: https://console.upstage.ai/docs/models/solar-pro-4 , https://console.upstage.ai/docs/models/history , https://console.upstage.ai/docs/capabilities/generate/reasoning

- 별칭(solar-pro-4)은 새 판이 나오면 바뀐다. 문항 품질을 고정하려면 서버 설정에 날짜 붙은 판(solar-pro-4-260806)을 적고, 캐시 열쇠에도 판 이름을 넣는다(어드바이저 D-Q01-3 의 캐시 구분과 맞음).
- 추론은 기본 꺼짐이다. 문서는 추출, 분류 같은 일에는 추론 없이 쓰라고 권한다. 추론을 켜면 추론 토큰이 출력 토큰으로 과금되고, max_tokens 를 다 먹으면 content 가 null 에 finish_reason length 로 끝난다. 문항 만들기는 **추론 끔(생략)** 을 기본으로 하고, 품질이 모자랄 때만 low 를 시험한다.
- 한국 지역 처리: 조직이 한국 지역 전용으로 승인된 경우 kr.api.upstage.ai 로 보내야 한다(403 data_residency_region_mismatch). 우리 조직 설정은 미확인.

## 2. 구조화 출력(json_schema, strict)

근거: https://console.upstage.ai/docs/capabilities/generate/structured-outputs

- 형식: Chat Completions 의 `response_format: {type: "json_schema", json_schema: {name, strict: true, schema}}`. OpenAI Structured Outputs 와 같은 부분 집합.
- 지켜야 할 것
  - 뿌리는 object, 모든 속성을 required 에 넣고, 모든 object 에 additionalProperties false, strict 는 true 여야 한다.
  - 빠질 수 있는 값은 required 에 두고 타입에 null 을 더한다(예: `["string","null"]`).
  - 중첩은 10단까지, `$defs` 와 지역 `$ref`(`#/$defs/이름`)만 된다.
  - 쓸 수 없는 것: allOf, oneOf, not, if/then/else, patternProperties, 재귀 `$ref`. 여러 모델에서 쓰려면 중첩 anyOf 도 피하고 enum 과 null 허용 칸으로 나타내라고 권한다.
  - 그래서 문항 종류마다 다른 모양(oneOf)으로 쓰지 말고, **한 모양에 종류(enum)와 종류별 칸을 null 허용으로** 둔다(3장 초안).
- 응답: JSON 이 `choices[0].message.content` 문자열로 온다. 파싱 전에 `finish_reason` 을 본다. stop 이면 온전, length 면 잘린 것이니 파싱하지 말고 max_tokens 를 올리거나 다시 부른다.
- 문서도 "스키마에 맞다고 값이 믿을 만한 것은 아니다"라고 적는다. 근거 문장 대조, 정답이 보기 안에 있는지, 보기 중복 같은 검사는 서버가 따로 해야 한다(D-Q01-3 과 같음).
- JSON 모드(json_object)는 대화에 JSON 이라는 낱말이 없으면 400 이다. 우리는 json_schema 를 쓰므로 해당 없다.

## 3. 오류와 다시 시도

근거: https://console.upstage.ai/docs/resources/error-codes , https://console.upstage.ai/docs/guides/rate-limits

| 상태 | 코드 | 우리 처리(제안) |
|---|---|---|
| 400 | invalid_request_body | 다시 시도 안 함. 스키마나 요청 버그로 기록 |
| 401 | invalid_api_key, api_key_is_blocked | 다시 시도 안 함. 관리자 알림 |
| 403 | api_key_is_not_allowed(잔액 없음, 결제 수단 없음), data_residency_region_mismatch | 다시 시도 안 함. 교사 화면에 "지금은 퀴즈를 만들 수 없어요" |
| 429 | too_many_requests(RPM, TPM, PPM 초과) | `X-Upstage-RateLimit-Retry-After-*` 머리글(유닉스 초) 시각 뒤 다시 시도 |
| 429 | usage_limit_exceeded(월 후불 한도 도달) | 다시 시도해도 소용없다고 문서가 명시. 다시 시도 안 함 |
| 499 | client_closed_request | 우리 쪽 시간 제한을 늘리거나 스트리밍 |
| 500, 502, 503 | internal_server_error 등 | 잠시 뒤 다시 시도 |
| 504 | gateway_timeout | 다시 시도, 요청 크기(자료 길이) 줄이기 |

- 문서 권장: 지수 백오프 다시 시도, 캐시, 묶음 처리. 속도 한도는 API 열쇠가 아니라 **조직 단위**로 센다.
- 어드바이저 D-Q01-3(일시 장애만 최대 2번)과 맞다. 다시 시도 대상은 429 too_many_requests, 500, 502, 503, 504 와 finish_reason length(이때는 max_tokens 를 올려 1번)로 좁힌다.
- 우리 조직의 RPM, TPM 수치는 문서 표가 등급별로만 있어 **미확인**(콘솔 Credit 화면에서 확인).
- Vercel 함수 시간 제한 안에 끝나야 한다. 10문항 생성 응답 시간은 미실측이라 1단계 뒤 한 번 잰다(미확인).

## 4. 비용 어림(10문항 1번)

가정(추정): 수업 자료 한글 3,000자, 지시와 스키마 약 1,500토큰, 자료 약 3,000~4,500토큰으로 입력 약 6,000토큰. 출력은 문항당 약 250토큰(문제, 보기, 정답, 해설, 근거 문장, 위치)으로 10문항 약 2,500토큰. 추론 끔. 한글 글자당 토큰 수는 공식 수치가 없어 **추정**.

| 단가 | 입력 | 출력 | 1번 합계 |
|---|---|---|---|
| 지금 할인가(0.15, 0.60) | 약 0.0009달러 | 약 0.0015달러 | **약 0.0024달러(약 3원)** |
| 정가(0.30, 1.20) | 약 0.0018달러 | 약 0.0030달러 | 약 0.0048달러(약 7원) |

- 같은 글 캐시(D-Q01-3)를 두면 다시 만들기 말고는 더 들지 않는다. 한 달 100번 만들어도 1달러 아래(추정).
- 추론을 low 로 켜면 출력 토큰이 늘어난다. 문서 예시에서는 출력 553토큰 가운데 423토큰이 추론이었다(그 예시 한정).

## 5. 입력 자료 보관과 학습 사용

근거: https://console.upstage.ai/docs/models/solar-pro-4 (API privacy), https://console.upstage.ai/docs/guides/contributor-mode , https://console.upstage.ai/docs/models/document-parse

| 판 | 보관 | 학습 사용 |
|---|---|---|
| solar-pro-4(일반) | 보관하지 않음. 서비스 제공에 꼭 필요하고 명시된 경우만 예외 | 학습에 쓰지 않음 |
| solar-pro-4-contributor(70% 싼 판) | 요청과 응답을 **1년 보관**, 전화번호와 이메일은 가린 뒤 저장 | 서비스 진단, 평가, **모델 학습에 씀** |
| Document Parse | 보관하지 않음 | 학습에 쓰지 않음 |

- contributor 판은 조직 Owner 가 켜야만 부를 수 있다. 콘솔에는 그 밖에 API 자료를 학습에 쓰게 하는 설정이 없다고 문서가 적는다.
- 제안: **contributor 판은 쓰지 않는다.** 교사 자료만 보내더라도 학급 정보가 섞일 수 있고, 7-5 원칙(외부 전송 최소화)과 맞지 않는다. 서버 설정에 모델 이름을 고정해 실수로 contributor 를 부르지 않게 한다.

## 6. Document Parse(OCR) 요금과 상한

근거: https://console.upstage.ai/docs/models/document-parse

| 항목 | 값 |
|---|---|
| 요금 | standard 쪽당 0.01달러, enhanced 쪽당 0.03달러. auto 모드는 복잡한 쪽만 enhanced 로 보냄 |
| 쪽 상한 | 동기 API 100쪽(넘으면 413), 비동기 API 2,000쪽 |
| 파일 크기 | 동기 100MB, 비동기 500MB(오류 코드 문서는 Document AI 서비스가 50MB 넘으면 413 이라고 적어 문서끼리 다름, **미확인**) |
| 형식 | JPEG, PNG, BMP, TIFF, HEIC, PDF, DOCX, PPTX, XLSX, **HWP, HWPX** |
| 한글 OCR | 지원. 글자 높이가 그림 높이의 2.5% 이상, 너비 640픽셀 이상 권장 |
| 글 층 있는 PDF | 260930 판 enhanced 는 인식한 글을 PDF 글 층과 대조해 오인식을 줄임 |

- 어드바이저 D-Q01-4 는 원본을 Document Parse 로 보내는 방식을 보류했다. 쓰게 되면 사진 1장이나 글 없는 쪽 1쪽에 약 14원(standard) 수준이다. HWP 를 다룰 수 있다는 점은 작업 줄 B(추출 라이브러리 비교)에 넘긴다.
- 별도 OCR 전용 API(document-ocr)도 있으나 요금은 이번에 확인하지 못함(**미확인**).

## 7. 한국어 문항 생성 JSON 스키마 초안

규칙 반영: 뿌리 object, 모든 속성 required, null 허용으로 선택 칸 표현, additionalProperties false, oneOf 와 anyOf 없음, `$defs` 사용.

```json
{
  "type": "object",
  "properties": {
    "items": {
      "type": "array",
      "description": "만든 문항 목록. 요청한 수만큼.",
      "items": { "$ref": "#/$defs/item" }
    }
  },
  "required": ["items"],
  "additionalProperties": false,
  "$defs": {
    "item": {
      "type": "object",
      "properties": {
        "kind": { "type": "string", "enum": ["mc4", "ox", "short", "pair"], "description": "사지선다, OX, 짧은 답, 낱말과 뜻 짝" },
        "question": { "type": "string", "description": "학생에게 보일 문제. pair 이면 낱말" },
        "choices": { "type": ["array", "null"], "items": { "type": "string" }, "description": "mc4 일 때 보기 4개, 그 밖에는 null" },
        "answer_index": { "type": ["integer", "null"], "description": "mc4 정답 보기 번호 0~3, 그 밖에는 null" },
        "answer_ox": { "type": ["boolean", "null"], "description": "ox 정답(참이면 true), 그 밖에는 null" },
        "answer_text": { "type": ["string", "null"], "description": "short 의 정답 또는 pair 의 뜻, 그 밖에는 null" },
        "accept": { "type": ["array", "null"], "items": { "type": "string" }, "description": "short 에서 함께 맞게 칠 다른 표현, 없으면 null" },
        "explain": { "type": "string", "description": "학생용 짧은 해설(한두 문장)" },
        "evidence": { "type": "string", "description": "정답의 근거가 되는 문장. 넣은 자료에서 고치지 않고 그대로 옮김" },
        "source": {
          "type": "object",
          "properties": {
            "chunk": { "type": "integer", "description": "서버가 붙여 보낸 자료 조각 번호" },
            "page": { "type": ["integer", "null"], "description": "원본 쪽 번호, 모르면 null" }
          },
          "required": ["chunk", "page"],
          "additionalProperties": false
        }
      },
      "required": ["kind", "question", "choices", "answer_index", "answer_ox", "answer_text", "accept", "explain", "evidence", "source"],
      "additionalProperties": false
    }
  }
}
```

- 출처 위치는 서버가 자료를 `[조각 3, 2쪽]` 처럼 번호 붙여 보내고 모델은 번호만 돌려주게 한다. 글자 위치(오프셋)를 모델이 세게 하면 틀리기 쉽다.
- 스키마가 막지 못하는 것은 서버 검사로 거른다(D-Q01-3): kind 와 칸의 짝(mc4 인데 choices 가 null), 보기 4개와 중복, answer_index 범위, evidence 가 해당 조각에 그대로 있는지(공백과 문장부호를 고른 뒤 비교), 문제나 해설에 정답이 그대로 드러나는지.
- strict 스키마에서 배열 길이(minItems, maxItems) 지원 여부는 문서에 없어 **미확인**. 문항 수와 보기 4개는 지시문과 서버 검사로 맞춘다.

## 8. 미확인 사항

- solar-mini-4-5 요금, document-ocr 요금
- 우리 조직의 속도 한도 등급(RPM, TPM)과 한국 지역 전용 여부
- Document Parse 파일 크기 상한(문서끼리 100MB 와 50MB 로 다름)
- strict 스키마의 minItems, maxItems, 글자 수 제한 지원
- 10문항 생성 응답 시간, 한글 토큰 수(비용 4장은 추정)
