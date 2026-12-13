# 감사 3차 서버 쪽 고침(D1, L2, L3, L4)

기준 커밋 32e9cb7, 브랜치 feat/phase1. 커밋, 푸시, 배포, 규칙과 색인 게시는 하지 않았다. 고친 파일은 lib/strokes.js, lib/purge.js, lib/rooms.js, tests/strokes.test.js, tests/purge.test.js, tests/rooms.test.js, 새 tests/indexes.test.js 뿐이다.

## 결과

| 번호 | 고친 것 | 확인 |
|---|---|---|
| D1(중간) | 쪽 지우기와 띄우기 질의를 같음 조건 하나(page)로만 묻게 바꿨다. 세대(epoch) 거르기, 시각(at) 정렬, 상한(지우기 500, 띄우기 300)은 코드에서 한다. 쪽 하나를 읽을 때 상한 pageScan 4,000(쪽 장부 2,000 에 지우기 전 옛 세대 여유) | strokes 시험 "감사 3차 D1": 운영처럼 복합 질의면 실패하는 엄격한 query 로 띄우기, 지우기, 다시 띄우기를 돈다. 옛 코드로 돌리면 실패 |
| D1 재발 막기 | tests/indexes.test.js: lib/ 의 모든 .query( 호출을 훑어 조건이 둘 이상이거나 조건과 다른 필드로 정렬하면 실패. 검사기 자체가 복합 예시를 잡는지도 시험 | 옛 strokes.js 로 돌리면 실패, 지금은 통과. purge.js, rooms.js 의 질의 6곳은 모두 조건 하나라 고칠 것 없음 |
| L2 | 정리 작업이 판서 장부를 lib/strokes.js ledger 와 같은 K.strokes(lid,'count'), K.strokes(lid,'person') 로 지운다 | purge 시험의 장부 확인을 두 해시로 바꿈 |
| L3 | 정리 작업이 마지막 로그인 뒤 1년(TEACHER_IDLE) 지난 교사를 탈퇴와 같이 지운다. 탈퇴 처리를 rooms.js 의 withdrawTeacher({fb, redis, now}, uid) 로 떼어 내 화면의 탈퇴와 정리 작업이 같이 쓴다. 질의는 lastLoginAt 범위 하나. 인증 기록 삭제는 scoped 가 아닌 원래 어댑터로 부른다 | purge 시험 "감사 3차 L3": 1년 지난 교사만 동의 기록, 인증 기록, 코드 색인, 반과 하위 모음이 지워지고 최근 교사는 남음 |
| L4 | /join 이 좌석 문서(별명)를 다시 확인 뒤에, 권한 문서의 ver 와 sid 가 그대로일 때만 트랜잭션으로 쓴다. 어긋나면 출입증을 무르고 409 code_changed | rooms 시험 "감사 3차 L4": 입장 중 번호 넘기기를 끼우면 새 학생 좌석에 앞 학생 별명이 남지 않음. 옛 rooms.js 로 돌리면 실패 |

## 시험

- `node --test tests/*.test.js`: pass 86, fail 0(전 81 에서 5개 늘어남)
- `node scripts/sim30.js`: 서버 호출 1,410번 모두 성공
- 고침 전 코드로 새 시험을 돌려 실패하는 것을 확인했다(strokes D1, indexes, rooms L4)

## 남은 것과 알릴 것

- 운영 DB 에 색인이 정말 없는지는 확인하지 않았다. 이제 질의가 단일 필드 색인(자동)만 쓰므로 색인 유무와 상관없이 돈다.
- 한 쪽에 옛 세대 선이 4,000개를 넘게 쌓이면(지우기를 여러 번 했는데 정리 작업 전) 지우기와 띄우기가 앞 4,000개만 본다. 지우기는 more 로 알리고 남은 옛 선은 정리 작업이 지운다. 띄우기는 지금 세대 선이 앞 4,000개 밖에 있으면 빠질 수 있으나, 장부상 한 쪽 지금 세대는 2,000(각자 300)을 넘지 않아 실제로는 드물다.
- 작업 폴더의 public/student.js, public/teacher.js, docs/DESIGN.md, Q02-laneB.md 변경은 이 줄이 아니다(다른 줄 작업).
