# 감사 1차 고침 — 작업 줄 J (rooms, auth, google-id, gcp)

고친 파일: lib/rooms.js, lib/auth.js, lib/google-id.js, lib/shared/gcp.js, lib/shared/fb.js, tests/rooms.test.js, tests/google-id.test.js, tests/fakes/fake-fb.js. 커밋하지 않았다.

## 시험
- `node --test tests/rooms.test.js tests/google-id.test.js`: pass 24, fail 0 (새 시험 7개)
- `npm test` 전체: pass 72, fail 0

## 고친 것

| 결함 | 고친 방법 | 시험 |
|---|---|---|
| F2 새로 뽑기 겹침 | 좌석 잠금 `class:lock:<rid>:<no>`(SET NX EX 10, 내 값일 때만 풂). reissue, reassign, kick 모두 잠금 안에서. mintCode 는 색인에 쓴 뒤 다시 읽어 내 해시가 아니면 내 코드를 지우고 409 seat_busy | 감사 F2: 세 번 겹쳐 눌러도 1번 코드 색인은 하나, 옛 코드는 code_wrong |
| F3 순서 | reissue, reassign 에서 dropCode 를 bumpSeat 보다 먼저. /join 은 출입증을 쓴 뒤 코드 키가 아직 있는지, 권한 문서 ver 와 sid 가 같은지 다시 보고 다르면 출입증을 지우고 409 code_changed | 감사 F3, F4 시험의 번호 넘기기 경우 |
| F4 퇴장 틈 | /join 이 출입증을 쓴 직후 막힘 키를 다시 보고 있으면 출입증을 지우고 403 blocked. 토큰은 그 뒤에 만든다 | 감사 F3, F4 시험의 퇴장 경우(출입증 키가 남지 않음) |
| F5 탈퇴 | 반 문서는 지우지 않고 owner '' 와 status 'deleting', deletedAt. 그 반 수업 id 와 반 id 를 `K.purge`(id 를 지금 시각으로 hset)에 넣어 정리 작업(lib/purge.js run)이 하위 모음까지 지우게 함. 학생 코드 색인은 바로 지우고, 권한 문서의 모든 좌석 ver 를 올리고 liveLid 를 비워 이미 들어온 학생의 읽기와 쓰기를 바로 끊음. 동의 기록은 바로 지우고 Firebase 인증 기록은 `fb.deleteAuthUser(uid)`(Identity Toolkit accounts:delete, 없으면 성공)로 지움 | 탈퇴 시험을 새 동작에 맞게 고침(대기열, 인증 기록 삭제 호출, 옛 출입증 pass_revoked) |
| F6 동의 | ownRoom 에서 class_teachers/{uid}.consentVer 가 CONSENT_VER 가 아니면 403 consent_required. CONSENT_VER 는 auth.js 한 곳에 두고 rooms.js 가 다시 내보냄 | 감사 F6 |
| F9 시도 수 | 코드를 보기 전에 IP 시도를 먼저 incrEx, 맞는 코드면 decr 로 되돌림. 기기 머리가 없으면 IP 로 센다. IP 는 req.ip(trust proxy) | 감사 F9: 40개 동시 요청 가운데 정확히 30개만 code_wrong, 10개는 429 |
| F10 /refresh | `rid:no` 분당 10회. 맞춤 토큰 uid 를 `cl_` + sha256('uid:' + 씨앗) 앞 20자로 고정(학생은 sid, 교사는 'teacher:'+uid+':'+rid). shared/tokens.js 는 고치지 않고 rooms.js 안 issue() 가 fb.createCustomToken 을 직접 부름 | 감사 F10: 11번째 429, 같은 학생 uid 하나 |
| F11 오류 처리 | tokensFor 를 차례로 await. sendErr 는 ClassError 가 아니면 상태와 관계없이 원문을 숨기고 conflict, unavailable, not_found, server_error 중 하나와 일반 문구. 구글 검증의 5xx 는 503 google_unavailable 로 | 감사 F11(409 원문 숨김) |
| F12 kid | 모르는 kid 로 인증서 다시 받기는 60초에 한 번 | 감사 F12: 모르는 kid 20번에도 받기는 1번, 61초 뒤 다시 1번 |
| 화면 요청 | GET /rooms 와 /teacher/session 의 반마다 liveLid(권한 문서에서, 없으면 '') | 감사 F11 시험 뒷부분 |

## 다른 줄이 알아야 할 것
- gcp.js SCOPES 에 identitytoolkit 범위를 더했다. 서비스 계정(firebase-adminsdk)은 보통 인증 관리 권한이 있지만 운영에서 실제 탈퇴로 한 번 확인해야 한다.
- 탈퇴 뒤 반 문서가 정리 전까지 남는다(owner '', status 'deleting'). 정리 작업은 대기열의 r… 를 purgeRoom 으로 지우므로 lib/purge.js 는 고칠 필요가 없었다. 다만 규칙(줄 K)은 status 'deleting' 반을 따로 막지 않아도 된다(좌석 ver 를 모두 올렸으므로 학생 토큰은 ver 불일치로 막힌다).
- 교사 맞춤 토큰 uid 도 고정되어 Firebase 인증 사용자가 반마다 하나만 생긴다. 탈퇴 때 이 cl_ 사용자들을 지우는 일은 범위 밖으로 남겼다.
- /join 의 기기 제한은 머리가 없으면 IP 단위로 분당 400(맞는 코드 상한과 같음)으로 센다.
