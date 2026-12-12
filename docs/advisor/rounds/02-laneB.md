# 작업 줄 B (C-02-2) 결과: 권한 문서 방식의 규칙 뼈대와 시험표

작성 2026-12-12, 실행자(Claude Opus). 읽기 전용 조사. 운영 데이터 접근, 설정 변경, 커밋 없음.
읽은 것: `02-advisor.md`(D-02-1~5), `01-laneB.md`, `docs/DESIGN.md` 5-2, 5-3, 6장, 9장, Firebase 공식 문서 2쪽.

## 0. 기존 구독이 권한 문서 변경 때 다시 검사되는가

**다시 검사된다(공식 근거 있음).** Firestore 과금 문서의 규칙 항목은 실시간 구독(listen)의 규칙 평가 시점을 이렇게 적는다.

> When you listen to the results of a query, you are charged for rule evaluation in all of the following cases: When you issue the query. Each time the query results are updated. Any time the user's device goes offline, then comes back online. Any time you update your rules. **Any time you update the dependent documents in your rules.**
> (https://firebase.google.com/docs/firestore/pricing , "Cloud Firestore Security Rules" 절)

규칙이 `get()` 으로 읽는 문서(의존 문서)가 바뀌면 그 구독의 규칙을 다시 평가한다는 뜻이다. 다시 평가해서 거절되면 구독은 `permission-denied` 오류로 끝난다(쭘 화면도 같은 오류를 받아 처리하고 있다). 따라서 권한 문서의 ver 를 올리거나 liveLid 를 비우면, 퇴장당한 학생이 화면을 고쳐 구독을 붙들고 있어도 서버 쪽에서 끊긴다.

단서와 대비책
- 위 문장은 과금 문서에 있는 것이고, "의존 문서가 바뀌면 거절되는 구독을 끊는다"를 동작으로 보장하는 별도 문서는 찾지 못했다. **에뮬레이터와 실제 zzoom DB 시험 모음(class_test_ 접두사) 양쪽에서 확인해야 한다**(시험표 T-03, T-04). 에뮬레이터가 이 재평가를 흉내 내지 않을 수 있으므로 실제 DB 시험이 기준이다.
- 끊기지 않는 것으로 드러나면 대안: (가) 수업 토큰 수명을 15분으로 줄이고 갱신 때 서버가 ver 와 liveLid 를 다시 확인한다(최악 지연 15분, 갱신 호출 31명 × 40분 / 15분 = 약 90번 늘어남). (나) 퇴장과 수업 종료 때 서버가 그 사람의 Firebase Auth 사용자(cl_ uid)를 비활성화(accounts:update disableUser)한다. 다만 이미 발급된 ID 토큰은 만료까지 살아 있어 (가)와 함께 써야 한다.

**비용 주의(작업 줄 C 로 넘김)**: 같은 문서에 따르면 의존 문서 읽기는 "Each time the query results are updated" 에도 과금된다. 판서, 채팅 구독이 갱신될 때마다 구독자마다 권한 문서 읽기 1건이 더 붙을 수 있다. 그러면 01-laneC 의 화면 쪽 읽기가 거의 두 배가 된다. 또 권한 문서가 바뀔 때마다 그 반 학생 31명의 모든 구독(사람당 5~7개)이 다시 평가된다. 그래서 **권한 문서에는 자주 바뀌는 값을 절대 넣지 않는다**(ver, owner, liveLid 만. 접속 상태, 쪽 번호, 잠금 같은 값은 수업 문서에).

## 1. 권한 문서와 토큰

권한 문서 `class_rooms/{rid}/access/doc`(학생, 교사 모두 직접 읽기 금지, 서버만 씀)

```
{
  liveLid: "L8f2k..." | null,        // 진행 중 수업. 수동 종료 때 null
  seats: {
    "1": { ver: 3, own: "o_x7Qa" },  // ver: 자격 세대, own: 기록 소유자 id
    ...
    "30": { ver: 1, own: "o_p2Lm" }
  },
  tver: 1                            // 교사 자격 세대(반 주인이 바뀔 때만)
}
```

- 한 문서에 30좌석이 다 들어가 규칙이 `get()` 한 번으로 본다(문서당 수백 바이트).
- `ver` 는 코드 재발급과 퇴장 때 오른다. `own` 은 번호를 다른 학생에게 넘길 때만 새 값이 된다(D-02-4).

토큰 클레임(class 이름 앱, 서버 발급)

| 클레임 | 학생 | 교사 |
|---|---|---|
| cl | 1 | 1 |
| rid | 반 id | 반 id |
| role | 'st' | 'tc' |
| no, ver, own | 좌석 번호, 발급 때 ver, own | 없음 |
| tver | 없음 | 발급 때 tver |
| lid | 수업 토큰일 때만 | 수업 토큰일 때만 |
| until | 반 토큰: 지금+1시간. 수업 토큰: min(자동 닫기 시각, 지금+1시간) | 같음 |

uid 는 `cl_` + 무작위. 번호와 별명을 넣지 않는다.

## 2. 규칙 뼈대 (class_ 부분, 의사 코드)

```
// zzoom DB 게시본(firestore.zzoom.rules)의 zzoom_meetings 블록은 그대로 두고 아래를 더한다.
match /databases/{database}/documents {

  function tok() { return request.auth.token; }
  function clBase(rid) {
    return request.auth != null
      && tok().get('cl', 0) == 1
      && tok().get('rid', '') == rid
      && tok().get('until', 0) is number
      && request.time.toMillis() < tok().until;
  }
  function acc(rid) { return get(/databases/$(database)/documents/class_rooms/$(rid)/access/doc).data; }

  // 교사: 반 주인 확인은 서버가 토큰 발급 때 했다. 규칙은 tver 만 본다.
  function isTc(rid) { return clBase(rid) && tok().role == 'tc' && acc(rid).tver == tok().tver; }

  // 학생: 좌석 ver 와 own 이 토큰과 같아야 한다(퇴장, 재발급, 재배정 모두 즉시 차단)
  function isSt(rid) {
    let s = acc(rid).seats[string(tok().no)];
    return clBase(rid) && tok().role == 'st' && s.ver == tok().ver && s.own == tok().own;
  }

  // 수업 자료: 토큰의 lid 가 경로의 lid 이고, 권한 문서의 liveLid 와 같아야 한다(수동 종료 즉시 차단)
  // 교사는 끝난 수업도 읽는다(돌아보기). 학생은 진행 중 수업만.
  function stLesson(rid, lid) { return isSt(rid) && tok().get('lid', '') == lid && acc(rid).liveLid == lid; }
  function tcLesson(rid, lid) { return isTc(rid) && tok().get('lid', '') == lid; }

  match /class_rooms/{rid} {
    allow get: if isTc(rid) || isSt(rid);
    allow list, write: if false;

    match /access/{d}        { allow read, write: if false; }   // 서버(Admin SDK)만
    match /seats/{no}        { allow read: if isTc(rid) || (isSt(rid) && no == string(tok().no)); allow write: if false; }
    match /notices/{id}      { allow read: if isTc(rid) || isSt(rid); allow write: if false;
      match /reads/{no}      { allow read: if isTc(rid); allow write: if false; } }
    match /tasks/{tid}       { allow read: if isTc(rid) || isSt(rid); allow write: if false;
      // 제출은 기록 소유자(own) 경로. 번호 재배정 뒤 새 학생은 새 own 이라 옛 기록 경로가 다르다.
      match /subs/{own}      { allow read: if isTc(rid) || (isSt(rid) && own == tok().own); allow write: if false; } }
    match /dm/{own}/msgs/{id} { allow read: if isTc(rid) || (isSt(rid) && own == tok().own); allow write: if false; }
  }

  match /class_lessons/{lid} {
    // 수업 문서에는 rid 가 있어야 한다. 학생 get 은 resource.data.rid 로 반을 안다.
    allow get: if tcLesson(resource.data.rid, lid) || stLesson(resource.data.rid, lid);
    allow list, write: if false;

    // 하위 모음은 수업 문서를 다시 읽지 않도록 토큰의 rid 를 쓴다(토큰 rid 와 수업의 rid 일치는 서버가 발급 때 확인).
    match /{sub}/{id} {
      allow read: if sub in ['strokes', 'shown', 'chat', 'polls', 'pages']
                     && (tcLesson(tok().rid, lid) || stLesson(tok().rid, lid));
      allow write: if false;
    }
    match /people/{no}       { allow read: if tcLesson(tok().rid, lid); allow write: if false; }
    match /hands/{no}        { allow read: if tcLesson(tok().rid, lid) || (stLesson(tok().rid, lid) && no == string(tok().no)); allow write: if false; }
    // 각자 그리기 원본: 경로에 own 을 쓴다(재배정 분리)
    match /mine/{own}/strokes/{id} { allow read: if tcLesson(tok().rid, lid) || (stLesson(tok().rid, lid) && own == tok().own); allow write: if false; }
  }
}
```

설계 메모
- 학생 규칙 한 번에 `get()` 은 권한 문서 1건뿐이다(`acc()` 를 여러 번 불러도 같은 문서라 한 번만 과금, 과금 문서 "only charged one read per dependent document").
- 하위 모음에서 `tok().rid` 를 쓰는 대신 수업 문서를 `get()` 해 rid 를 확인하면 의존 문서가 둘이 된다. 서버가 수업 토큰을 줄 때 lid 가 그 rid 의 수업인지 확인하므로 토큰 rid 로 충분하다. 수업 문서 get 에서만 `resource.data.rid` 를 함께 본다.
- 경로 키를 번호(no)에서 소유자(own)로 바꾼 곳: subs, dm, mine. 교사 화면은 own 과 번호의 짝을 seats 와 access 로 안다(교사는 seats 전체를 읽는다. access 는 교사도 못 읽으므로 seats 문서에 own 을 함께 적는다).
- 자동 종료는 수업 토큰 until 로 끝난다. 수동 종료는 서버가 liveLid 를 null 로 바꾸면 의존 문서 변경으로 구독이 다시 평가되어 학생 쪽이 거절된다. 교사는 끝난 수업을 계속 읽는다.
- `pages` 는 수업 자료 쪽 그림 메타(쭘 pages 와 같은 자리)로 넣어 두었다. 없으면 빼도 된다.

## 3. 입장과 막힘(서버, 규칙 밖)

| 일 | 서버가 하는 일 |
|---|---|
| 첫 입장, 새 기기 입장 | 코드 HMAC 으로 반, 번호를 찾고 `class:block:{rid}:{no}` 가 있으면 423 과 풀리는 시각. 없으면 지금 ver, own 으로 pt 와 토큰 발급. **교사 승인 없음**(01-laneB 시험표의 "교사 허락 전 출입증 없음" 항목은 폐기) |
| 퇴장 | 트랜잭션으로 access.seats[no].ver += 1, seats/{no}.ver 도 같이. Redis 에 `class:block:{rid}:{no}` 24시간(EX 86400). pt 기록은 ver 가 달라 다음 요청에서 거절 |
| 일찍 풀기 | `class:block:{rid}:{no}` 삭제. ver 는 그대로라 학생은 코드로 다시 입장해 새 토큰을 받는다 |
| 코드 재발급 | 옛 코드 색인 삭제, 새 코드 색인, ver += 1. 막힘 없음 |
| 번호 재배정 | ver += 1, own 새 값, 새 코드. 옛 own 의 subs, dm, mine 은 남고 교사만 읽는다 |
| 수업 열기, 닫기 | liveLid 설정, null. 반당 하나라 열려 있으면 409 |
| 공용 기기 | 입장 화면의 "이 기기는 여럿이 써요"(기본 켜짐, D-02-5)면 pt 를 sessionStorage 에만, Firestore 는 memoryLocalCache. 창을 닫으면 출입증과 캐시가 함께 사라진다 |

Q-02-2 답(퇴장 직후 같은 코드로 재입장 막기): 위 표의 `class:block` 확인이 입장(`/api/join`)과 토큰 갱신(`/api/refresh`) 두 곳에 들어간다. 갱신에도 넣는 까닭은 퇴장 직전에 받은 pt 로 갱신을 부르는 경우까지 막기 위해서다(갱신은 ver 비교로도 거절되지만 이중으로).

## 4. 규칙 시험표

준비 공통: 에뮬레이터(`@firebase/rules-unit-testing`)에 반 A(좌석 1~5), 반 B, 진행 수업 LA(반 A), LB(반 B). 실시간 재평가 항목(★)은 실제 zzoom DB 의 `class_test_` 모음에서도 따로 돌린다.

| 번호 | 시험 이름 | 준비 | 기대 결과 |
|---|---|---|---|
| T-01 | 학생 공개 자료 읽기 | 3번 수업 토큰(ver, own 일치) | LA 의 strokes, chat, polls, shown 목록 읽기 허용 |
| T-02 | 학생 개인 자료 | 3번 토큰 | subs/{own3}, dm/{own3}, mine/{own3} 허용. own4 경로 거절. people 거절. access 거절 |
| T-03 ★ | 기존 구독 중 퇴장 | 3번이 strokes, chat, subs 를 구독 중. 서버가 access.seats.3.ver += 1 | 세 구독 모두 permission-denied 로 끝남(실제 DB 에서 몇 초 안에 끝나는지 잰다). 새 구독도 거절 |
| T-04 ★ | 수동 종료 뒤 기존 구독 | 3번이 LA strokes 구독 중. 서버가 liveLid = null | 학생 구독 끝남. 같은 시점 교사 구독은 유지 |
| T-05 | 자동 종료 | 가짜 시계로 수업 토큰 until 지남 | 학생, 교사 모두 수업 자료 읽기 거절(교사는 새로 받은 돌아보기 토큰으로만). 서버 갱신은 수업 토큰을 더 주지 않음 |
| T-06 | 재접속 | 3번 구독 중 오프라인 뒤 온라인(ver 변화 없음) | 구독 이어짐(규칙 재평가 통과). 퇴장된 뒤 재접속이면 거절 |
| T-07 | 새 기기 입장 | 3번 코드로 두 번째 기기 입장 | 교사 승인 없이 토큰 발급. 두 기기 모두 읽기 허용(ver 그대로). 교사 화면 기록만 남음 |
| T-08 | 공용 기기 학생 교체 | 공용 모드에서 3번 사용 후 창 닫음, 같은 기기에서 4번 입장 | 3번 pt 와 캐시 없음(sessionStorage, memoryLocalCache). 4번이 3번 subs, dm 을 못 읽음. 캐시에서 3번 문서가 보이지 않음(화면 시험) |
| T-09 | 번호 재배정 뒤 옛 기록 | 3번(own3) 제출. 재배정으로 own3b, ver+1 | 새 학생은 subs/{own3}, dm/{own3}, mine/{own3} 거절, 자기 own3b 만 허용. 옛 학생 토큰 전부 거절. 교사는 둘 다 읽음 |
| T-10 | 코드 재발급 | 3번 코드 재발급(ver+1, own 그대로) | 옛 토큰 거절, 새 코드로 입장한 토큰은 옛 제출(own3) 읽기 허용(기록은 같은 학생 것) |
| T-11 | 퇴장 직후 같은 코드 재입장 | 퇴장 뒤 바로 3번 코드로 /api/join, /api/refresh | 둘 다 423 과 풀리는 시각. 서버 시험 |
| T-12 | 24시간 뒤 재입장 | 가짜 Redis 시계 24시간 1초 | 입장 허용, 새 ver 로 토큰 발급 |
| T-13 | 일찍 풀기 | 교사가 unblock | 즉시 입장 허용 |
| T-14 | 다른 반 섞임 | 반 A 3번 토큰으로 반 B 자료, LB 자료 | 모두 거절 |
| T-15 | 같은 반 다른 수업 | 반 A 어제 수업 토큰(lid=어제)으로 LA 읽기 | 거절(lid 불일치, liveLid 불일치) |
| T-16 | 교사 토큰 | 반 A 교사 토큰 | access 제외 전부 읽기. 끝난 수업 돌아보기 허용. 반 B 거절. tver 올리면(주인 이전) 옛 교사 토큰 거절 |
| T-17 | 쭘 토큰과 섞임 | zz 클레임 토큰으로 class_ 읽기, cl 토큰으로 zzoom_meetings 읽기 | 둘 다 거절. 쭘 기존 규칙 시험(AIroom) 그대로 통과 |
| T-18 | 반 목록 둘러보기 | 학생, 교사 토큰으로 class_rooms 목록 | 거절 |
| T-19 | 권한 문서 의존 과금 확인 | 실제 DB, strokes 구독 30분, 갱신 100번 | 사용량 화면에서 규칙 의존 읽기가 갱신마다 붙는지 잰다(작업 줄 C 와 같이) |
| T-20 | 쓰기 전부 거절 | 학생, 교사 토큰으로 class_ 어디든 set, update, delete | 모두 거절(쓰기는 서버만) |

## 5. 01-laneB 에서 바뀐 것

- 시험표의 "같은 번호 다른 기기: 교사 허락 전 출입증 없음"은 폐기(사용자 결정: 새 기기도 승인 없음). T-07 로 대체.
- "개인 자료만 ver 검사, 공개 자료는 until 까지" 절충은 D-02-1 로 기각. 모든 학생 읽기가 권한 문서를 본다.
- "수업 토큰 until 로만 종료" 는 D-02-2 로 수동 종료에 liveLid 검사를 더함.
- 경로 키를 subs/{no}, dm/{no}, mine/{no} 에서 {own} 으로 바꿈(D-02-4). 설계서 6장 표도 같이 바꿔야 한다(작업 줄 A 몫).
