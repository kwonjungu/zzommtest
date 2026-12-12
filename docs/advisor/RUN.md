# 어드바이저 부르는 법 (실행자용 메모)

저장소 루트에서, 백그라운드로 돌린다(끝날 때까지 기다리지 않는다).

## 첫 차례
```
codex exec -m gpt-6.3-astra -c model_reasoning_effort="high" -s read-only \
  -C "C:/Users/권준구/Desktop/AIroom" \
  -o docs/class-2026-12-12/advisor/rounds/01-advisor.md \
  "docs/class-2026-12-12/advisor/ADVISOR-BRIEF.md 를 읽고 그 서류의 어드바이저 역할로 첫 차례(6장)를 해라. 파일은 고치지 말고 5장 형식으로만 답하라."
```

## 다음 차례
```
codex exec resume --last -o docs/class-2026-12-12/advisor/rounds/NN-advisor.md \
  "docs/class-2026-12-12/advisor/rounds/(NN-1)-claude.md 를 읽고 다음 차례를 5장 형식으로 내라."
```

- `-s read-only`: 어드바이저는 파일을 고치지 않는다(설계와 판단, 명령만).
- 어드바이저 답은 Claude가 직접 읽고 확인한다. 사용자 질문(U-)은 Claude가 사용자에게 묻는다.
- 학생 개인정보는 넘기지 않는다.
- 어드바이저 명령의 작업 줄은 Claude(Opus)가 직접 병렬로 실행한다. 같은 파일을 두 줄이 동시에 고치지 않는다.
- 어드바이저는 1-1 갈래의 판단이 생겼을 때만 부른다. 세부는 Claude가 정하고 다음 보고에 묶어 알린다.
