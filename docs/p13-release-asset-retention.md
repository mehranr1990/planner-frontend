# P13 release-asset retention

## Problem
`next start` serves `/_next/static/*` from the image's own `.next/static`. The web image is rebuilt and
replaced on every release (Dockerfile, built by the backend repo's `compose.yaml`, service `web`), so the
previous release's hashed chunks disappear. A tab that is still running the previous build (the update
flow lets users postpone with "Later") then gets 404s the next time it lazy-loads a chunk or a font.
The local shell is protected by the service worker (it keeps the current and one previous precache
generation), but online-tree chunks and any chunk not in the precache are not.

## What was implemented (smallest change, no compose edit)
1. `scripts/local-sw-manifest.mjs .next` runs after `npm run build` and writes
   `public/local-precache.{js,json}` (must exist before `next start`).
2. `scripts/retain-release-assets.mjs --current .next --previous /previous/app/.next` copies the
   previous release's *own* hashed static files into this image's `.next/static` (never overwriting).
   Hashed names are content-addressed, so a same-name file is always identical.
3. Dockerfile: a `previous` stage `FROM ${PREVIOUS_IMAGE}` bind-mounted read-only into that single RUN
   step. `ARG PREVIOUS_IMAGE` defaults to the bare node image, which has no `/app/.next`, so the default
   build retains nothing and cannot fail.

Exactly one previous generation is kept: every build writes `.next/release-own-assets.json` (files it
produced before merging). The next build copies only the files listed there, not what the previous
build had itself retained, so the set never accumulates. An old image from before this mechanism has no
record and its whole static dir counts as its own.

## What the deployer must do (assumption: compose builds the new image while the old one is deployed)
Pass the tag of the currently deployed web image as a build arg, e.g. in the backend repo:

```
docker build --build-arg PREVIOUS_IMAGE=planner-web:current -t planner-web:next .
```

or `build.args.PREVIOUS_IMAGE` in `compose.yaml` (owned elsewhere, not edited here). Tag the new image
as `current` only after it is healthy, so the next build sees it as "previous". Without that arg the
behaviour is the old one (no retention); nothing breaks.

If hosting is changed to a persistent volume for `.next/static`, the equivalent is: do not delete the
volume's files on deploy, only delete files older than two releases (the own-list file gives the per-release set).

## Related settings (owned by other agents / the build)
* `deploymentId` in `next.config.ts` makes Next append `?dpl=<id>` to static URLs. The service worker
  already matches `/_next/static/*` with `ignoreSearch`. The manifest script reads it from
  `required-server-files.json` or `NEXT_DEPLOYMENT_ID` and mixes it into the content hash.
* `/local-precache.js` is fetched by the worker with `updateViaCache: "none"`; add it next to `/sw.js`
  in `headers()` (no-cache) when convenient.

## Operator commands (scripts/p13-docker, compose.yaml untouched)
```
# Linux/macOS: <new-tag> <previous image tag OR container name of the running web service>
scripts/p13-docker/build-release.sh planner-web:next planner-web:current   --build-arg NEXT_PUBLIC_API_ORIGIN=https://... --build-arg NEXT_PUBLIC_APP_VERSION=1.2.3
# Windows
powershell -Command "& scripts/p13-docker/build-release.ps1 -NewTag planner-web:next -Previous planner-web:current -ExtraArgs @('--build-arg','NEXT_PUBLIC_APP_VERSION=1.2.3')"
```
Both run `docker build --build-arg PREVIOUS_IMAGE=<prev> -t <new> .` (BuildKit). If `<previous>` is the name of a
container, its image is used (e.g. the running `<project>-web-1`). Pass the same NEXT_PUBLIC_* build args compose uses.
With the existing compose setup: build with the script, then point the web service's `image:` tag at the new
tag (or retag it as the tag compose uses) and `docker compose up -d web`. Keep the old image until the new one is healthy;
the next release uses the new image as `<previous>`.

* One generation only: release N keeps N and N-1 files; N-2 files disappear at the build of N+1.
* NOT retained: non-hashed/dynamic routes, HTML/RSC payloads, server code, `public/` files, anything outside
  `.next/static`; releases older than one generation; and a release whose image was already deleted before the build.
* Verified results are below.

## Verified (real docker build, Docker 29.9.3, buildx 0.38.1)
Test images p13-retention-test/web:A,B,C (NEXT_PUBLIC_APP_VERSION 1.0.0-A/B/C, C built from B):
* A: 270 static files, retained 0 (no PREVIOUS_IMAGE: build succeeds, "no previous release found").
* B (PREVIOUS_IMAGE=A): 278 files; copied 8 (A-only: 5 chunks + 3 build-manifest files); 262 identical names skipped.
* `next start` on B: A-only `/_next/static/chunks/0dy-6rfygm5bm.js` and B-only `chunks/1czp70fcgdb7z.js` both HTTP 200
  `application/javascript` (A-only file sha256 equals A's); bogus chunk 404.
* C (PREVIOUS_IMAGE=B): 287 files; all 8 A-only files gone, all B files present (B's retained set is not re-copied).
