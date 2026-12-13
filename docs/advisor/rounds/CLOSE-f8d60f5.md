| 번호 | 판정 | 근거 파일:줄 (HEAD `f8d60f5`) |
|---|---|---|
| R4-01 | 해결 | `public/quiz-make.js:438-471` 선택한 쪽만 전송 |
| R4-02 | 미해결 | `public/quiz-make.js:431-444,463-471` 확인 뒤 다른 쪽으로 바꿔도 확인 표시 유지 |
| R4-03 | 해결 | `lib/quiz-agent.js:154-159` 모든 문항 문자열 가림 |
| R4-04 | 미해결 | `public/consent.js:12`, `public/quiz-make.js:168-176,213` 최초 확인에서 제외한 문항을 복원하면 재확인 없이 전송 |
| R4-05 | 미해결 | `public/app.js:42`, `public/student.js:64,141-159,346-347` 종료 알림을 놓친 공용 탭에서 앞 학생으로 자동 입장 |
| R4-06 | 해결 | `lib/shared/util.js:50-53`, `lib/game.js:448,486` 명령 인자 제거 |
| R4-07 | 해결 | `lib/quiz-agent.js:48-50,104,136`, `lib/quiz-gen.js:107` 대화를 사용자 메시지로 분리 |
| R4-08 | 해결 | `lib/quiz-agent.js:171-172`, `public/quiz-make.js:93-95,180-182` 전체 삭제 방지와 삭제 확인 |
| R4-09 | 해결 | `lib/quiz-gen.js:205-208,293`, `lib/quiz-agent.js:115` 재시도마다 차감 |
| R4-10 | 해결 | `lib/quiz-gen.js:267-281` 두 상한 동시 검사와 장애 시 거절 |
| R4-11 | 미해결 | `lib/quiz-agent.js:142-145` 3개 중 1개만 검사해도 하나씩 다시 풀었다고 안내 |
| R4-12 | 미해결 | `lib/quiz-agent.js:68-71,84` `-1`과 `1`, `.5`와 `5`를 같은 답으로 인정함을 재현 |
| R4-13 | 해결 | `public/quiz-make.js:173-178,200-202` 편집 잠금과 변경된 초안의 응답 폐기 |
| R4-14 | 해결 | `public/quiz-host.js:52,277` 이전 수업 실시간 회차 제외 |
| R4-15 | 해결 | `public/quiz-play.js:21-23,297-313`, `lib/quiz.js:564-566` 서버 기준 재예약 |
| R4-16 | 해결 | `public/app.js:49-52`, `public/teacher.js:39-43` 뒤로 가기 때 구독과 인증 정리 |
| R4-17 | 해결 | `public/lesson.js:438-445,489-491,537` 종료 처리 중복 방지 |
| R4-19 | 해결 | `lib/shared/util.js:44-46` 보이는 글자 검사 |
| R4-20 | 해결 | `lib/polls.js:127-129` 정규화한 보기 중복 거절 |
| 신규 01 중간 | 미해결 | `lib/quiz-agent.js:169`, `public/quiz-make.js:181-182`, `lib/quiz.js:210,231` 30문항에서 삭제를 거절하고 추가만 적용하면 31문항이 되어 저장 불가 |
| 신규 02 중간 | 미해결 | `public/quiz-make.js:449-452`, `public/quiz-extract.js:22-23,214` 미리보기마다 PDF 전체를 다시 읽어 최대 200회, 50MiB 문서 기준 누적 약 9.8GiB 처리 |

**지정 항목만** — R4-02, 04, 05, 11, 12와 신규 2건을 다시 확인한다. 개인정보 확인 누락과 공용 기기 자동 입장이 남아 종결할 수 없다.