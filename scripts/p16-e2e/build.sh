#!/bin/bash
# usage: build.sh  (caller holds the heavy-job lock). Production build "p16B" in LIVE api mode (as deployed), API origin points nowhere.
cd "$(dirname "$0")/../.." || exit 1
NEXT_PUBLIC_API_MODE=live P13_DIST=.next-p16B NEXT_PUBLIC_APP_VERSION=1.0.0-p16B NEXT_DEPLOYMENT_ID=p13-p16B NEXT_PUBLIC_API_ORIGIN=http://127.0.0.1:9 npx next build
