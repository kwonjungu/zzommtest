# 감사 2차 화면 쪽 고침(줄 M)

기준: docs/advisor/rounds/P1-audit2.md 의 N1(화면 몫), N2, N3. 고친 파일은 public/ 아래만이고 커밋하지 않았다.

| 결함 | 고친 곳 | 고친 내용 |
|---|---|---|
| N1 끝난 수업에 갇힘 | public/api.js teacherEnterRoom, public/teacher.js startLesson | teacherEnterRoom 이 교사 토큰 응답의 status 와 review 를 돌려준다. 목록에서 '수업으로 가기'를 눌렀는데 그 수업이 이미 끝났으면(review 또는 status ended) 맞춤 토큰 로그인을 풀고 "지난 수업은 저절로 닫혔어요. 새 수업을 열어요." 알림 뒤 바로 새 수업을 열어 들어간다. 새 수업도 끝난 상태로 오면 멈추고 반 목록으로 돌린다 |
| N2 쪽 번호 0부터 | public/lesson.js drawPage, 좌석표 teacherPage, 학생 heartbeat getPage | 수업 문서 page 와 판서 쪽을 둘 다 1부터로. 쪽 값이 없으면 1 |
| N3 consent_required | public/api.js tcall, public/teacher.js | 교사 API 가 403 consent_required 를 받으면 공통 처리기(setConsentHandler)가 맞춤 토큰 로그인을 풀고 동의 대기 표시를 지운 뒤 동의 화면(consentStep)으로 돌린다. 원래 오류는 그대로 던져 부른 곳이 멈추게 한다 |

## 확인
- public/*.js 전부 ES 모듈 문법 점검 오류 0
- 가짜 서버(scripts/dev-fake.js, 포트 3310)와 Playwright(크로미움, 1024×768)
  - 첫 화면: '코드로 들어가기', '선생님으로 시작' 단추
  - 교사: 동의 화면이 뜨고 수집 목적, 보유 기간 등 항목이 보임
  - 학생: 코드 입력(RBQC-XG22 꼴로 끊어 표시), 별명 화면, 별명 '토끼' 뒤 입장 요청 성공. 그다음 실시간 연결 단계에서 가짜 서버 토큰을 실제 Firebase 가 받지 않아 "연결이 잠깐 끊겼어요" 화면(예상된 한계)
  - 콘솔 오류: 별명 없는 첫 입장의 409(별명 요구, 정상 흐름)와 가짜 토큰 로그인 400 만 있고 화면 코드 오류는 없음
- API 대조(curl): 새 수업 page 1, 상태 바꾸기 page 0 은 400 bad_page(화면이 이제 0을 보내지 않음), teacher-token 응답에 status 와 review 가 있고 진행 수업은 live 와 false, 반 목록에 liveLid
- 한계: 교사 화면은 실제 구글 로그인이 있어야 들어가므로 N1(끝난 수업에서 새 수업 열기)과 N3(동의 화면으로 돌리기)는 브라우저로 끝까지 돌려 보지 못했다. 미리보기나 운영 주소에서 확인해야 한다
