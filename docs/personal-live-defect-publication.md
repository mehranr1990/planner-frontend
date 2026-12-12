# Personal live defect correction publication

2026-12-12, Asia/Tehran. This publication covers FL-C02, FL-C04, FL-C05 and FL-C07 only. Personal live acceptance remains blocked. Project and Admin have not started. No deployment, Docker change or Backend modification is part of this publication.

## Reviewed corrections

| Area | Published behavior | Regression evidence |
| --- | --- | --- |
| FL-C02 | Production explains the notification diagnostic restriction and exposes no send action; nonproduction still sends through an enabled channel. | Two rendered tests check absence of production controls/requests and nonproduction transport, idempotency and acceptance disclaimer. Hooks remain unconditional. |
| FL-C04 | English/Persian balance heading accurately names IRR accounts. Calculation and exact-money behavior are unchanged. | Two existing heading assertions updated; numerical assertions retained. |
| FL-C05 | English/Persian overview guidance directs users to each tab's actual requirement/progress rather than hardcoded thresholds. | Existing Insights transport/render/message tests retained. Collecting counters still use server-provided `have`/`need`. |
| FL-C07 | Transfers and Capture expenses include `occurredAt` for midnight of the selected date in the account timezone, alongside that `localDate`. | Three ledger tests pass, including rendered exact transfer and stale Capture conversion; both outgoing payloads assert the Tehran historical-day UTC instant. A real same-fixture historical Capture expense succeeded against unchanged Backend. |

Existing native POST authentication forms, mobile selected-day Calendar rows and Notes, Planning, Support and Work routes are preserved from parent `551f22d91ecf49ae04f60c8ec07f8adaf329a5b9`. FL-C01/C03/C06 were not rewritten. Their deployed rechecks remain necessary.

## Reused quality evidence

The December 9 full checkpoint plus latest whole-file Finance, Insights, message, transport and December 12 ledger follow-ups reconcile to **2,793 passed, zero failed, 33 skipped, 369 test files**. Follow-ups replace overlapping file results; their counts are not added to the full run. Two owner-deferred B02 tests remain excluded by name in the original run; no new exclusion was introduced.

API type check and Next type generation passed December 9. Final compiler, lint and production build passed December 12 after FL-C07. Lint has zero errors and one existing unrelated unused-variable warning in `tooling/personal-c01-c12/inventory.mjs`. The production audit initially failed with a network error, then the authorized read-only retry found zero production vulnerabilities. No suite, audit or live workflow was rerun for this publication. No automated E2E was used.

The [sanitized publication evidence](personal-live-defect-publication-evidence.json) records exact reused gate times, test-file replacement totals, source hashes and preservation results. Original raw results remain local under `test-results/personal-final-live` and `docs/personal-final-live-evidence`.

## Publication content and security scope

Only the eleven approved Client source/test files and these two sanitized documentation files are selected. Live runners, memory-only credential handoffs, arbitrary-command browser bridge, raw DOM snapshots, session identifiers, interrupted/initial runs, full request logs, screenshot and temporary report-generation helpers are excluded from Git publication. These local artifacts are retained rather than deleted. Raw DOM snapshots may contain account or synthetic planner text; they are not suitable as a publication attachment.

The review scans the new verification tools/reports and the exact staged blobs for embedded credential literals, bearer/session material, private payloads, signed query links and unnecessary artifacts. Staged content must match the explicit allowlist. Existing 28 retained untracked files and 51 historical records must still match their original hashes. The publication evidence records this review without copying sensitive matched text or local raw logs.

## Read-only deployment inspection

Inspected Client `Dockerfile`, `.dockerignore`, `next.config.ts`, package scripts and `public/sw.js`, plus the existing Backend Compose web/proxy definitions and PowerShell/shell Compose wrappers. None was modified or executed to deploy.

- Compose `web` builds `${FRONTEND_CONTEXT:-../planner}` and uses mutable tag `mehran-planner/web:local`. The context can point to another checkout. The wrappers anchor the Backend project directory and load an operator env file; they do not fetch Git or build automatically. An older context checkout, an image not rebuilt, or a running container using an earlier image are plausible explanations, not established causes.
- Dockerfile performs `COPY . .`, then `npm run build`, and the runtime starts `next start` from the copied `/app`. `.dockerignore` excludes host `.next`, `.git` and `.env*`, but includes `src`. The inspected definitions do not bind-mount a Client checkout over `/app`. Copying a host's historical `.next` is not supported by this Dockerfile.
- `NEXT_PUBLIC_API_MODE=live` and same-origin API configuration are build arguments. Runtime environment changes alone do not rebuild public bundles. A wrong API setting does not by itself explain identical old JS asset hashes.
- No `generateBuildId`, deployment ID, Git checkout step or Git-revision image label exists in the inspected Client configuration. Build IDs are not Git SHAs. The proxy uses persistent Nginx Proxy Manager configuration; actual upstream routing, running image IDs and host checkout were not inspected.
- The inspected service worker has no fetch handler/cache. It does not explain an old application shell through service-worker caching. Actual proxy/browser caching is unverified.

On December 12, public `/sign-in` still exposed build `n_7lnQtDq4NtTvKaM_ZuS`, the same 19 entry asset paths, and no native form method (GET default). December 9 asset bytes matched the historical deployment. Neither observation establishes the deployment root cause or the served Git SHA.

## Expected identity and owner verification commands

Expected source revision is the **new publication SHA returned with this commit**, not its parent. The already validated local build ID is **`bEGlLj5ofbr2UptXnYJod`**. That is the expected ID only if that exact existing artifact is used. A fresh Docker build normally generates another ID; its expected public ID is the `.next/BUILD_ID` from that exact running image. Do not equate any build ID with a Git SHA. The old ID `n_7lnQtDq4NtTvKaM_ZuS` cannot demonstrate this correction release.

The following are owner-run, read-only PowerShell verification commands. Set the actual checkout paths and the exact new SHA reported by publication. They do not build, restart, recreate or deploy anything. Use the same `PLANNER_ENV_FILE` and wrapper as the real deployment. Avoid printing the full resolved Compose config, container environment or logs because they can contain secrets.

```powershell
$backendRoot = 'D:\New folder\planner-backend' # actual deployment checkout
$frontendRoot = 'D:\New folder\planner'       # actual deployment checkout
$expectedClientSha = '<new publication SHA>'
$composeWrapper = Join-Path $backendRoot 'deploy\planner-compose.ps1'
git -C $frontendRoot rev-parse HEAD
git -C $frontendRoot ls-remote origin refs/heads/main
git -C $frontendRoot diff --exit-code $expectedClientSha -- src Dockerfile next.config.ts package.json package-lock.json .dockerignore

# Resolve context without displaying the rest of the operator configuration.
$resolved = (& $composeWrapper config --format json) | ConvertFrom-Json
[pscustomobject]@{
  FrontendContext = $resolved.services.web.build.context
  WebImageTag = $resolved.services.web.image
  PublicApiMode = $resolved.services.web.build.args.NEXT_PUBLIC_API_MODE
  PublicApiOrigin = $resolved.services.web.build.args.NEXT_PUBLIC_API_ORIGIN
}
& $composeWrapper ps web
$webContainer = ((& $composeWrapper ps -q web) | Select-Object -First 1).Trim()
docker inspect $webContainer --format '{{.Image}}'
docker image inspect mehran-planner/web:local --format '{{.Id}}'
docker inspect $webContainer --format '{{json .Mounts}}'
$runningBuild = ((& $composeWrapper exec -T web cat /app/.next/BUILD_ID) -join '').Trim()
$runningBuild

# Content hashes from the running container must match the publication manifest.
$published = Get-Content (Join-Path $frontendRoot 'docs\personal-live-defect-publication-evidence.json') -Raw | ConvertFrom-Json
foreach ($file in $published.sourceFiles) {
  & $composeWrapper exec -T web sha256sum ("/app/" + $file.path)
  # Compare output hash with $file.sha256; no private data is printed.
}

# Public shell and entry assets; no credentials or private endpoint needed.
$publicResponse = Invoke-WebRequest 'https://planexa.ir:8443/sign-in' -Headers @{'Cache-Control'='no-cache'} -UseBasicParsing
$publicHtml = $publicResponse.Content
[pscustomobject]@{
  HttpStatus = $publicResponse.StatusCode
  MatchesRunningBuild = $publicHtml.Contains($runningBuild)
  StillContainsOldBuild = $publicHtml.Contains('n_7lnQtDq4NtTvKaM_ZuS')
}
$entryPaths = [regex]::Matches($publicHtml, 'src="([^"?]+\.js)(?:\?[^\"]*)?"') |
  ForEach-Object { $_.Groups[1].Value } | Select-Object -Unique
$assetClient = [System.Net.Http.HttpClient]::new()
$hashEngine = [System.Security.Cryptography.SHA256]::Create()
foreach ($assetPath in $entryPaths) {
  $assetUrl = 'https://planexa.ir:8443' + $assetPath
  $assetBytes = $assetClient.GetByteArrayAsync($assetUrl).GetAwaiter().GetResult()
  $publicHash = ([BitConverter]::ToString($hashEngine.ComputeHash($assetBytes))).Replace('-', '').ToLowerInvariant()
  $artifactHash = ((& $composeWrapper exec -T web sha256sum ("/app/.next/" + $assetPath.Replace('/_next/', ''))) -split '\s+')[0]
  [pscustomobject]@{Asset=$assetPath; PublicSha256=$publicHash; ArtifactSha256=$artifactHash; Match=($publicHash -eq $artifactHash)}
}
$assetClient.Dispose()
$hashEngine.Dispose()
```

Expected: checkout equals the published SHA; context points at that checkout; source hashes match; running container image equals the intended image; public HTML contains the running build ID, not the historical one; every referenced JS asset is available and its public-byte SHA256 matches the running artifact. If rebuilding, record build/source/image provenance before interpreting these comparisons. Git is excluded from the image, so container `git rev-parse` is not an available attestation. Route HTTP 200 alone does not establish authenticated UI behavior.

## Exact remaining live rechecks

1. Reattest served Client/Backend revisions and migration ledger through M135. After an independently authorized release, recheck native POST on all public auth forms without sending credentials by GET; successful hydrated login alone does not close FL-C01.
2. Verify production has no notification-test action or request; nonproduction retains its diagnostic. Confirm IRR heading in English/Persian with an additional currency present; verify server-driven Insights requirements and collecting/ready states; test transfer and Capture expense for today and a historical selected date in the actual account timezone, with fresh ledger/Capture read-back, exact amounts and conflict behavior.
3. On 390px mobile Month, select a day containing an actual Personal Event and see readable selected-day rows; recheck Day/Week/Agenda. Exercise the existing authenticated Notes, Planning, Support/Moderation and Work surfaces and Communications/configuration bindings after the expected release is served. Counters, dots and route status alone are insufficient.
4. Diagnose actual Support evidence upload 500 (request `7f9307e1-5999-4b12-9192-c45089454caa`) and Voice completion 503 (`c1747d5d-178c-4563-939a-63199d532018`) in sanitized operator logs. Recheck genuine scanner availability, new evidence lifecycle/download/ownership and rendered Voice upload/detach/durable cleanup/worker/retry using genuine eligible state. No root cause or ClamAV success is asserted.
5. Recheck browser Focus pause/resume/finish, await mutations before navigation, reload and verify FINISHED/history. The delayed browser session read-back was ABANDONED; independent successful API Focus lease/recovery does not close this browser scenario.
6. Preserve fixtures. Empty Support/Moderation catalogs, populated Communications, alternate effective configuration and other unexercised authorized scenarios remain distinct future prerequisites; no Admin-dependent acceptance is inferred. Genuine Push/email delivery and exact worker readiness remain unverified. Project remains stopped.

**PERSONAL LIVE ACCEPTANCE BLOCKED BY UNRESOLVED DEFECTS OR REQUIRED PREREQUISITES**
