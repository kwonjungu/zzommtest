# A 보안과 권한 기준

1. 교사 경로마다: 구글 ID 토큰 검증(aud, iss, exp, kid, sign_in_provider google.com), 반 주인(owner uid) 확인, 동의 판 번호(CONSENT_VER) 확인. 새 라우터(tasks, polls, quiz, quiz-gen)까지 모두.
2. 학생 경로마다: X-Class-Pass 출입증, 권한 문서(class_rooms/{rid}/access/now)의 그 번호 ver 와 sid 일치, 24시간 막힘. 퇴장, 코드 재발급, 번호 양도 직후 옛 출입증과 옛 토큰이 쓰기와 읽기 모두 막히는지.
3. 반과 수업 경계: 학생이 다른 반의 수업, 같은 반의 옛 수업에 쓰거나 읽을 수 없는지. 수업 쓰기는 lessons.assertLessonWritable(fb, lid, rid, now) 를 거치는지.
4. 수업 닫기: 손으로 닫음(liveLid 비움)과 3시간 자동 닫기 뒤 모든 학생 쓰기 경로와 수업 자료 읽기 경로가 막히는지(판서, 접속 신호, 손, 투표 답과 내 답 조회, 그림 과제 제출, 실시간 퀴즈).
5. Firestore 규칙(rules/firestore.class.rules): 학생이 남의 mine, subs, dm, hands, runs/students 를 못 읽음, people 과 access 를 못 읽음, ver 나 liveLid 불일치면 아무것도 못 읽음, 브라우저 직접 쓰기 없음. 쭘 토큰과 수업 토큰이 서로의 모음을 못 읽음.
6. 정답과 결과 조기 노출: 퀴즈 원본과 회차 문서, 실시간 문서, 응답 몸에 마감 전 정답이나 정오가 없는지(실시간은 접수만, 각자 풀기는 정오만, 정답과 해설은 마감 뒤 students/{sid} 에만). 투표 집계는 공개 전 학생에게 안 보이는지. 다음 문항이 미리 보이지 않는지.
7. 미니 게임: iframe sandbox(allow-scripts 단독), postMessage 받는 쪽의 출처와 창 검사(host 없으면 받지 않음), 게임에 문제와 정답을 넘기지 않음, CSP 에 unsafe-inline 없음.
8. 학생 코드 원문이 저장, 로그, 응답(발급 때 한 번 빼고)에 나오지 않는지. 틀린 코드 속도 제한(IP 분당 30, 기기 분당 10)이 동시 요청에도 지켜지는지.
