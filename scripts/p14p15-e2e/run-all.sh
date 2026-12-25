#!/usr/bin/env bash
# P14/P15 acceptance run. Strictly sequential: ONE server on port 3924 at a time, never two browsers at once, a fresh profile dir per suite+engine.
#
# Builds are made BEFORE this script (not run by it). From the repo root, one after the other:
#   B (full build, used by suites 1,2,3,4,5):
#     P13_DIST=.next-p14-B NEXT_PUBLIC_APP_VERSION=1.0.0-B NEXT_DEPLOYMENT_ID=p14-B NEXT_PUBLIC_API_ORIGIN=http://127.0.0.1:9 npx next build
#   A (the real P13 schema, Dexie v1+v2 only; used ONLY by suite 3's A->B update; the one exception to "one build"):
#     P13_DIST=.next-p14-A NEXT_PUBLIC_APP_VERSION=1.0.0-A NEXT_DEPLOYMENT_ID=p14-A NEXT_PUBLIC_API_ORIGIN=http://127.0.0.1:9 NEXT_PUBLIC_LOCAL_SCHEMA_CAP=2 npx next build
#   (the env NAME P13_DIST is what next.config.ts reads; the directories are P14-specific. NEXT_PUBLIC_P13_TEST_HOOKS is NOT set: no suite needs window.__p13.)
# The harness itself runs `node scripts/local-sw-manifest.mjs <dist>` before each `next start` (lib.mjs startServer).
cd "$(dirname "$0")/../.." || exit 1
OUT="${P14_EVIDENCE:-D:/New folder/PLANEXA_CLIENT_AUDIT/P14_P15/evidence}"
export P14_EVIDENCE="$OUT"
mkdir -p "$OUT/screens"
rm -f "$OUT/run-all.done"
for suite in suite1 suite2 suite3 suite4 suite5; do
  for engine in chromium firefox webkit; do
    echo "=== $suite $engine $(date +%T)"
    node "scripts/p14p15-e2e/$suite.mjs" "$engine" > "$OUT/$suite-$engine.log" 2>&1
    echo "exit $?" >> "$OUT/$suite-$engine.log"
    # no server may outlive a suite (a leftover would be refused by the next one, by design)
    sleep 2
  done
done
echo ALL_DONE > "$OUT/run-all.done"
