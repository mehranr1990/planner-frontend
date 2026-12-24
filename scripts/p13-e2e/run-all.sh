#!/usr/bin/env bash
# Final acceptance run (sequential): builds are made beforehand with the A/B environment (see P13_HANDOFF.md).
cd "$(dirname "$0")/../.."
OUT="${P13_EVIDENCE:-D:/New folder/PLANEXA_CLIENT_AUDIT/P13/evidence}"
mkdir -p "$OUT"
for e in chromium firefox webkit; do node scripts/p13-e2e/suite1.mjs $e > "$OUT/suite1-$e.log" 2>&1; done
for e in chromium firefox webkit; do node scripts/p13-e2e/suite2.mjs $e > "$OUT/suite2-$e.log" 2>&1; done
node scripts/p13-e2e/push.mjs > "$OUT/push-chromium.log" 2>&1
echo ALL_DONE > "$OUT/run-all.done"
