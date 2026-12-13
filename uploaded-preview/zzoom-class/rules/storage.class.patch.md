# Storage 규칙 수정안(문서만, 게시 안 함)

Storage 는 백암이, 쭘, 쭘 수업이 버킷 하나와 규칙 하나를 함께 쓴다(01-laneD 4장, 게시본 = AIroom storage.rules). 규칙은 OR 라서, 지금처럼 두면 백암이 출입증(ba)을 가진 누구나 `class/` 폴더를 읽고 쓸 수 있다(어드바이저 D-01-5, 01-laneB 1-2).

## 1. 고칠 곳 한 군데(AIroom storage.rules)

```diff
     function notZz(top) {
-      return top != 'zzoom' && top != 'zzoom-vendor';
+      return top != 'zzoom' && top != 'zzoom-vendor' && top != 'class';
     }
```

이 한 줄로 백암이(ba)와 카피본(cp) 출입증이 `class/` 아래에 닿지 못한다. 쭘 블록은 그대로다.

## 2. 더할 블록(1단계는 막기만)

1단계에서 쭘 수업은 Storage 를 쓰지 않는다(사진 제출 보류 7-3, 퀴즈 자료는 브라우저에서 글만 뽑음 7-6). 그래서 `class/` 는 모두 막아 둔다.

```
    // ─── 쭘 수업(class/) — zzoom-class rules/storage.class.patch.md ───
    // 1단계: 아무도 읽고 쓰지 못한다(서버 Admin 만). 수업 자료 쪽 그림이나 사진 제출을 열 때 아래 주석 블록으로 바꾼다.
    match /class/{rest=**} {
      allow read, write: if false;
    }
```

나중에 열 때의 모양(참고, 지금 넣지 않음): 경로 `class/{rid}/{lid}/{file}`, 읽기는 `cl==1 && rid 일치 && until 안` 인 맞춤 토큰, 쓰기는 쭘처럼 서버가 허가마다 주는 업로드 전용 클레임(up)으로 create 만. Storage 규칙은 Firestore 권한 문서를 읽을 수 없으므로 퇴장 즉시 차단은 토큰 until(최대 1시간)까지다. 그래서 학생 파일을 둘 때는 서버가 짧은 수명(15분)의 업로드 토큰만 준다.

## 3. 게시 절차(사용자 승인 뒤, 01-laneD 5장)

1. 게시 직전 Storage 게시본을 Rules API 로 받아 AIroom storage.rules 와 같은지 확인. 다르면 멈춘다.
2. 위 1과 2를 넣은 합본을 임시 폴더에서 `firebase deploy --only storage --project airoom-ebce3` 로 게시. Firestore 는 대상에 넣지 않는다.
3. 지금 게시본 ruleset 이름을 기록해 두고(되돌리기용), 게시 뒤 백암이 파일 열기와 쭘 회의 자료 열기를 확인한다.
4. 합본은 AIroom 저장소의 storage.rules 에도 같은 내용으로 반영해야 운영 원본과 게시본이 어긋나지 않는다(AIroom 쪽 변경은 사용자 승인 필요).
