# E 통합과 회귀 기준

1. 후보 전체를 본다: git diff <기준 커밋> 과 git status -uall 의 미추적 파일까지. 보고서 파일만 바뀐 것은 무시.
2. 계약(TEAMS-CONTRACT.md 와 최신 판정의 작업 줄)과 구현 보고서의 주장마다 실제 코드가 있는지. 없는 주장 목록.
3. 덮어쓰기: 한 파일을 여러 갈래가 고쳤으면 앞 갈래의 변경이 살아 있는지(T02 검토에서 좌석 끊김 모양이 사라짐).
4. 연결: server.js 라우터 목록, 각 모듈의 createRouter 인자 모양과 실제 deps, public/api.js 도우미와 서버 경로와 몸 모양, 화면 모듈이 실제로 teacher.js, student.js, lesson.js 에 붙었는지(서버 연결과 화면 연결을 따로 판정).
5. 문법과 모듈: public/*.js 문법(tests/public-syntax.test.js), 같은 이름 두 번 선언, 없는 export 를 import 하는지.
6. 시험 품질: npm test 결과, 새 시험이 고치기 전 코드에서 실패하는지, 가짜 함수(가짜 guard, 가짜 auth)가 실제 결함을 가리지 않는지(P1-audit1 F1), 기대값이 실제 키 이름과 맞는지.
7. 실제 조립 시험(tests/server.test.js)과 scripts/sim30.js 결과.
