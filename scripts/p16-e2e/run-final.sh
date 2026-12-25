#!/bin/bash
# P16 follow-up final run: builds (p16B, p16C, p16A, p16T, p16UT) then the browser suites. The CALLER holds the heavy-job lock.
cd "$(dirname "$0")/../.." || exit 1
EV="${P16_EVIDENCE:-D:/New folder/PLANEXA_CLIENT_AUDIT/P16/evidence}"
mkdir -p "$EV/browser" "$EV/final"
export P14_PORT=3926 P14_EVIDENCE="$EV/browser"
b() { # name version origin takeover
  NEXT_PUBLIC_LOCAL_TAKEOVER="$4" NEXT_PUBLIC_API_MODE=live P13_DIST=".next-$1" NEXT_PUBLIC_APP_VERSION="1.0.0-$1" NEXT_DEPLOYMENT_ID="p13-$1" NEXT_PUBLIC_API_ORIGIN="$2" npx next build > "$EV/build-$1.txt" 2>&1
  echo "build $1 exit $?" >> "$EV/final/summary.txt"
}
: > "$EV/final/summary.txt"
b p16B http://127.0.0.1:9 ""
b p16C http://127.0.0.1:9 ""
b p16A http://127.0.0.1:4010 ""
b p16T http://127.0.0.1:9 1
b p16UT http://127.0.0.1:9 1
run() { r=$(node "scripts/p16-e2e/$1.mjs" "$2" $3 2>&1 | grep -E "^(FAIL|DONE)" | cut -c1-240 | tr '\n' ' '); echo "$2 $1 $3 :: $r" >> "$EV/final/summary.txt"; sleep 2; }
for e in chromium firefox webkit; do
  for s in suite9 suite10 suite11 suite13 suite14 suite15 suite16 suite17 suite18 suite19; do run $s $e; done
  run suite20 $e
done
for e in chromium firefox webkit; do run suite12 $e; run suite21 $e; run suite16 $e p16T; done
run push16 chromium p16B
run push16 chromium p16T
echo ALL_DONE >> "$EV/final/summary.txt"
