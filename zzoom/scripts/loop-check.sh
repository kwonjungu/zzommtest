#!/usr/bin/env bash
# 고리 관문: 하나라도 실패하면 0 이 아닌 값으로 끝난다. 사용: bash scripts/loop-check.sh
set -euo pipefail
cd "$(dirname "$0")/.."
echo "[1/4] 단위 시험"; SKIP_EMULATOR=1 npm test >/tmp/loop-unit.log 2>&1 || { tail -40 /tmp/loop-unit.log; exit 1; }
grep -E "^# (pass|fail)" /tmp/loop-unit.log
echo "[2/4] 서버용 도형 사본"; node -e "const fs=require('fs');if(fs.readFileSync('lib/shapes.js','utf8').replace(/\r\n/g,'\n')!==require('./scripts/build-shapes').build()){console.error('lib/shapes.js 가 public/shapes.js 와 다름: node scripts/build-shapes.js');process.exit(1)}"
echo "[3/4] 그림 검사"; node scripts/check-assets.js
echo "[4/4] 화면 흐름(흉내 서버)"
PORT=${LOOP_PORT:-3390}; OUT=$(mktemp -d)
node scripts/dev-fake.js $PORT >/tmp/loop-dev.log 2>&1 & DEV=$!
trap 'kill $DEV 2>/dev/null || true' EXIT
sleep 4
python tests/mvp_e2e.py http://localhost:$PORT "$OUT" >/tmp/loop-e2e.log 2>&1 || { tail -30 /tmp/loop-e2e.log; exit 1; }
N=$(grep -c "^OK" /tmp/loop-e2e.log); echo "화면 흐름 OK $N 단계"; [ "$N" -ge 26 ] || { echo "단계 수 부족"; exit 1; }
echo "관문 통과"
