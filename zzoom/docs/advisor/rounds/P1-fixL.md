# 감사 2차 서버 쪽 고침(작업 줄 L)

기준: docs/advisor/rounds/P1-audit2.md, 브랜치 feat/phase1(6464bbd 위, 커밋하지 않음). 고친 파일: lib/rooms.js, lib/lessons.js, server.js, tests/rooms.test.js, tests/lessons.test.js. public/ 은 건드리지 않았다.

| 결함 | 고친 것 | 시험 |
|---|---|---|
| N1(중간) 자동 닫기 지난 수업이 반 목록에 남음 | lib/rooms.js liveLidOf: 반 목록(GET /rooms, POST /teacher/session)이 liveLid 수업 문서를 읽어, 끝났거나 없으면 '', closeAt 이 지났으면 lessons.closeIfExpired 로 그 자리에서 닫고 '' 를 낸다(반마다 읽기 1건 더). lessons.js 가 closeIfExpired 를 export | rooms.test "감사 2차 N1"(4시간 뒤 '' 이고 수업 ended, 권한 문서 liveLid 비움, 없는 수업도 '') |
| N4(낮음) req.ip 가 X-Forwarded-For 첫 값을 믿음 | server.js 의 trust proxy 를 뺐다. rooms.js clientIp 는 Vercel(env VERCEL)에서 x-real-ip, x-vercel-forwarded-for 만 쓰고, 그 밖에서는 소켓 주소. X-Forwarded-For 는 보지 않음 | rooms.test "감사 2차 N4". 기존 시험 묶음은 X-Real-IP 머리로 바꿈 |
| N5(낮음) 수업 토큰 두 곳이 무작위 uid | lessons.js issueFixed: rooms.tokenUid 와 같은 규칙. 교사 'teacher:'+uid+':'+rid, 학생 sid | lessons.test "감사 2차 N5"(두 번 받아도 같은 uid, uid 에 교사 id 원문 없음) |
| N6(낮음) 비싼 확인이 횟수 제한보다 먼저 | /refresh 와 학생 /lessons/:lid/token 이 출입증 해시 단위로 먼저 세고 확인한다 | rooms.test "감사 2차 N6"(가짜 출입증 11번째 429, Retry-After) |
| N7(낮음) 학생 30명 상한이 동시 요청에 약함 | 반 만들기를 교사 단위 Redis 잠금(class:lock:teacher:<uid 해시>, 15초) 안에서 세고 만든다. 잠금에 걸리면 409 room_busy | rooms.test "감사 2차 N7"(20명 반 셋을 동시에, 하나만 201, 합계 30 이하) |

결과: `node --test tests/*.test.js` 81개 통과(76에서 5개 더함), `node scripts/sim30.js` 1410번 모두 성공.

넘길 것(public, 다른 줄 몫): N2 화면 쪽 번호 1부터, N3 403 consent_required 를 동의 화면으로, N1 화면 쪽(teacher-token 의 review 면 새 수업 열기). 서버 N1 고침으로 반 목록에서는 끝난 수업이 더 나오지 않지만, 교사가 열어 둔 화면이 3시간을 넘기는 경우는 화면이 review 를 보고 처리해야 한다.
