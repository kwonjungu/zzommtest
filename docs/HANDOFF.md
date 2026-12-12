# 쭘 수업(실시간 수업 소통·모니터링 앱) — 이어받기

2026-12-12 서류 작업 세션에서 갈라져 나온 새 작업. 이 파일과 같은 폴더의 `DESIGN.md`(설계서 초안)를 먼저 읽는다.

## 목표
경기도교육청 하이러닝이 2027년 2월 종료 → 교사가 직접 운영하는 **나만의 수업 소통 앱**. 쭘 회의 앱(AIroom /zzoom)을 바탕으로 수업용으로 만든다. Codle(코딩 수업 플랫폼)처럼 교사가 반을 만들고 학생이 과제를 내는 흐름 + 실시간 도형 판서 + 교사 모니터링.

## 사용자가 정한 것 (질문 답변)
- 첫 기능: 알림장·공지 / 반 채팅·1:1 채팅 / 과제 제출·피드백 / 질문·설문·투표 (넷 다)
- 위치: AIroom 안 새 화면 (가칭 a-iroom.vercel.app/class)
- 학생 입장: 반 코드 + 번호(별명), 실명·이메일 없음
- 중심 활동: 도형 그리기(실시간 판서)
- **교사가 할 일을 최소화** (설계서 1-3)
- Solar API(Upstage) 활용 방안을 물음 → 설계서 7-5에 초안

## 설계서 상태 (DESIGN.md)
- 1장 개요(하이러닝 종료 근거: 에듀프레스 보도·교육청 공문), 1-3 교사 할 일 최소화 표
- 3장 쭘 재사용 표, 4장 구조(쓰기는 서버, 브라우저는 Firestore 읽기만, 비밀은 Redis), 6장 데이터 모델(class_rooms / class_lessons)
- 7-1 도형 판서 스키마(kind line/arrow/rect/ellipse/tri/poly), 7-4 모니터링 좌석표, 7-5 Solar 활용(피드백 초안·채팅 지킴이·질문 묶음·자료→문항·하이러닝 자료 옮기기·쉬운 말·수업 메모)
- 13장: 결정 질문 대신 **기본값으로 정함**(lib/class 새 폴더로 서버 분리, /class, 보관 반 자료 학년도 끝·수업 자료 30일, 자동 닫기 3시간, 마우스+손가락, 운영 브랜치에서 새 브랜치)

## 2차 초안(2026-12-12, 쭘 코드 대조)
lib/zzoom/routes.js, public/zzoom/api.js, firestore.rules 와 견줘 고친 것:
- 5-1 교사 확인: 학교 접근 코드는 공용이라 선생님을 못 가림, 쭘 creator 는 토큰 해시(12시간)라 1년짜리 반에 못 씀 → 반마다 교사 코드(PBKDF2)
- 5-2 반 코드: 소금 친 해시로는 코드로 반을 못 찾음 → 앱이 6자리(헷갈리는 글자 뺌) 생성 + HMAC 색인 class:code:{HMAC}. 출입증 두 겹(pt 12시간, Firebase 토큰 1시간·50분 갱신)
- 6장 각자 그리기: 같은 strokes 모음이면 규칙이 못 걸러 남의 판서가 읽힘 → mine/{no}/strokes 하위 모음
- 7-4·8장 heartbeat: 쭘 실제 60초(설계서 30초는 틀림) + 화면 이탈 때 즉시 1회
- 9장 규칙 표, 10장 API(teacher, code, join, allow, refresh), 11-1 DESIGN.md(애플 토큰) 적용표, 12-1 1단계 작업 묶음 7개, 13장 기본값 5개 추가
- 수정 전 원본: 스크래치패드 DESIGN.before.md(임시)

## 3차 초안(2026-12-12, 별도 저장소로 분리 — 사용자 결정)
- 저장소 kwonjungu/zzoom-class(비공개), Vercel 프로젝트 zzoom-class, 서울 icn1. https://zzoom-class.vercel.app/api/health 가 region icn1 로 응답(확인함)
- 데이터는 쭘과 같은 Firestore DB zzoom, 같은 Redis(class_, class: 접두사). 교사는 구글 로그인(교사 코드 안은 버림). 쭘 코드는 필요한 것만 복사
- 환경변수: FIREBASE_* 웹 설정 6개, KV_REST_API_URL/TOKEN 은 AIroom 에서 복사, CLASS_CODE_SECRET 새로 만듦.
  **FIREBASE_SERVICE_ACCOUNT 는 민감 값이라 CLI 로 못 옮김 — 사용자가 Vercel 화면에서 넣어야 함**
- 처음 한 번 콘솔 일: Firebase 구글 로그인 켜기, 승인 도메인에 zzoom-class.vercel.app 추가
- 어드바이저(Codex gpt-6.3-astra high) 위임: docs/advisor/

## 남은 일
1. 설계서 내용을 사용자와 확정 → 사용자 전역 규칙대로 **한/글(HWPX)로 변환**해 전달(md-to-hwp 스킬). md는 원고로 둔다.
2. 1단계 개발(반·수업 열기, 학생 입장, 도형 판서, 접속 좌석표) — 착수 전 사용자 확인.

## 지켜야 할 것
- 고정 세팅은 저장소 맨 위 CLAUDE.md(= AGENTS.md) 표가 기준이다. 바꾸지 않는다.
- AIroom 저장소는 읽기만 한다(쭘 원본). 공유 DB 와 Redis 의 쭘 자료는 읽지도 쓰지도 않는다.
- 푸시는 사용자가 요청할 때만, main 이 운영 배포.
- 모든 작업은 독립 감사 2회 연속 통과 뒤 확정, 운영 주소에서 확인
- 학생 개인정보는 외부 AI(Solar, JEV 등)에 보내지 않는다(학생 1, 학생 2로 치환)
