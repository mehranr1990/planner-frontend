# SH-B1 and SH-B2 — Backend diagnosis and correction handoff

Updated 2026-12-15. The corrections are **published** in Backend `3c7bdbf` (`origin/main`). **Not deployed.**

Both root causes were **reproduced locally** on the isolated test database, with synthetic fixtures only. No production data was used. No production load was repeated, and no production service was touched.

## SH-B2 — unified calendar returns 404 (two confirmed root causes)

| | Root cause (reproduced) | Correction |
|---|---|---|
| **PROJECT section and unfiltered calendar** | `meetings.list` skips meetings that have become unavailable (403/404, `meetingUnavailable`) **only when no `sourceFilter` is passed**. With a filter it rethrew them: `if (sourceFilter) throw error`, added with the aggregation in `5074455`. The calendar aggregation **always** passes a `sourceFilter`. So one meeting whose Project was archived (or that the user left) made `/me/calendar/aggregate` 404 for **every** member and the organiser. Reproduced: after archiving one Project, `NotFoundException` with `sourceKind=PROJECT` and without a filter, for both member and owner. | `apps/api/src/modules/meetings/application/meetings.service.ts`: remove that line. The unavailable meeting is left out exactly as in the unfiltered `GET /meetings`. Every other error still propagates. |
| **SOCIAL section** | `activities.unified` selects activities by my participation and skips only `DELETED` activities. Deleting a Group does not delete its activities, and the per-Group `rt.run(actor, groupId)` → `kernel.participate` answers **404 before any read**, because the Group's custody is no longer `ACTIVE`. Reproduced: after the Owner deletes a Group, the Social calendar 404s for the Owner (organiser). A member who only **left** is handled correctly (no failure; the activity is not shown). | `apps/api/src/modules/social/application/activities.service.ts`: for a **Group** context only, the kernel's admission `NotFoundException` means "this Group is no longer readable": its activities are not projected. Any other error, and any error for independent activities, still propagates. |

**Verified not defective:** for Project **tasks**, archive keeps accepted work visible to the assignee (approved `allowArchived` semantics), while leave and delete remove it. Neither ever failed the calendar.

**Shared code:** the unified Work aggregation uses the same `activities.unified` (fixed), and workload uses the same meeting collection (fixed). The meeting `calendarOccurrences` path is unchanged.

**Regression tests**, each confirmed to **fail without** the fix and pass with it:

- `meetings.spec.ts` — "SH-B2: an archived or left Project meeting never breaks the unified calendar and is not exposed". Covers PROJECT and unfiltered, member and owner; the archived meeting stays unavailable; an outsider gets `[]`.
- `social-hardening.spec.ts` — "SH-B2: a left or deleted Group does not break the unified Social calendar, and exposes nothing".
- `project-work.spec.ts` — "SH-B2: archived, deleted or left Projects never break the unified Project task calendar". Guards the approved semantics.

## SH-B1 — HTTP 500 under concurrent reads (root cause confirmed locally)

### Local reproduction

New integration file `apps/api/test/integration/sh-b1-concurrency.spec.ts`. The database client uses the **exact production `DatabaseService` settings**: pg pool `max: 5`; `connectionTimeoutMillis`, `query_timeout` and `statement_timeout` = `DB_HEALTH_TIMEOUT_MS` = 2000 ms; interactive transaction `timeout: 15000`; Prisma's default `maxWait`. One user reads `GET /projects/{id}/access/me` for 50 projects at once.

| Measurement | Result |
|---|---|
| One `access/me`, sequential | ~300 ms; it holds one pooled connection for its whole `kernel.run` transaction |
| 50 parallel, production settings | **39 × 500**, 11 × 200; total 3.6 s; **every** failure was pg-pool's `timeout exceeded when trying to connect` |
| Same run with the pool acquisition timeout raised to 60 s (test only) | the next 2 s limit fires instead: **Prisma `P2028`** "Unable to start a transaction in the given time" |
| Lock, statement or deadlock errors | **none** |

**Confirmed root cause:** a throughput limit, not lock contention. 50 transactions of ~300 ms each on a 5-connection pool queue for about 3 s (5 at a time; same-user serialization would take about 15 s). The waiting requests exceed the 2 s pool-acquisition limit (pg-pool) and the 2 s transaction-start limit (Prisma `maxWait`).

- Both errors were **unmapped**, so they became HTTP 500.
- Prisma's native code for the same condition, `P2024`, was **already** mapped to 503. With the `PrismaPg` driver adapter that code never appears, and pg-pool's error arrives instead.
- This is consistent with the production failure rates, and with the brief degradation after a burst (queued transactions still drain).

### Correction (minimal, evidence-based)

`apps/api/src/platform/database/persistence-error.ts`:

- `P2028` → 503, next to the existing `P2024`.
- pg-pool's **exact** acquisition-timeout error (plain `Error`, message `timeout exceeded when trying to connect`, raised only by pg-pool's queue timer) → 503.

Both are established overload conditions. The response is the existing safe envelope `SERVICE_UNAVAILABLE` plus the requestId. **Unchanged:** the global exception filter, pool size, timeouts, locks, authorization and transactions.

**Tests:**

- `foundation.spec.ts` (unit): P2028 → 503; the exact pg-pool error → 503; look-alikes (another class, another text) stay unmapped.
- `sh-b1-concurrency.spec.ts` (integration): 50 parallel reads give only 200 or 503 with the safe envelope, never 500, and the causes are exactly the two overload errors. It **fails without** the correction (the 500s return).

**Client mitigation (published, `12cb6af`):** SH-C1 keeps at most 4 meeting-source reads in flight, and treats a refused source as unavailable with explicit retry.

### What this does not change (owner decision, not applied)

Capacity stays as it is: about 5 concurrent transactions per API instance, and `access/me` costs ~300 ms locally. Any capacity change is a **production configuration or code decision** and must follow the production diagnostics below:

1. **Pool size (`max: 5`).** Raise it only after confirming PostgreSQL `max_connections`, current usage and database CPU (step 5 below), and with every API and worker process counted. It is hard-coded today, so changing it is a code change.
2. **Pool acquisition timeout tied to `DB_HEALTH_TIMEOUT_MS` (2 s).** The same value also sets every query and statement timeout. Decoupling them is a small code change. **Not proposed for this batch.**

**SH-B1 is not closed by tuning.** Bursts now get an honest, retryable 503 instead of a 500, but capacity stays the same.

## Production diagnostics (read-only, one block)

Run in PowerShell on the production host. The script **prints no secrets**: no environment dump, connection string or password. PostgreSQL is queried with the container's own environment, and only non-sensitive settings are printed. Nothing is restarted, written or reconfigured.

```powershell
# Planexa SH-B1 / SH-B2 read-only diagnostics — prints no secrets
$ErrorActionPreference = 'Continue'
Set-Location 'D:\personal\planner-backend'
$from = '2026-12-14T21:45:00Z'; $to = '2026-12-14T22:25:00Z'
$api = docker ps -a --filter 'label=com.docker.compose.project=mehran-planner' --filter 'label=com.docker.compose.service=api' --format '{{.Names}}' | Select-Object -First 1
$wrk = docker ps -a --filter 'label=com.docker.compose.project=mehran-planner' --filter 'label=com.docker.compose.service=worker' --format '{{.Names}}' | Select-Object -First 1
$pg  = docker ps -a --filter 'label=com.docker.compose.project=mehran-planner' --filter 'label=com.docker.compose.service=postgres' --format '{{.Names}}' | Select-Object -First 1
$px  = docker ps -a --filter 'label=com.docker.compose.project=mehran-planner' --filter 'label=com.docker.compose.service=proxy' --format '{{.Names}}' | Select-Object -First 1
"== 1. Containers"; docker ps -a --filter 'label=com.docker.compose.project=mehran-planner' --format 'table {{.Names}}\t{{.Status}}\t{{.Image}}'
"== 2. Restarts / OOM / start time"
foreach ($c in @($api, $wrk, $pg, $px)) { if ($c) { docker inspect $c --format "$c OOMKilled={{.State.OOMKilled}} Restarts={{.RestartCount}} StartedAt={{.State.StartedAt}} Image={{.Image}}" } }
"== 3. Image build times (is production at the reviewed revision?)"; docker image inspect mehran-planner/api:local --format '{{.Id}} created {{.Created}}'
git -C 'D:\personal\planner-backend' log -1 --format='source HEAD %h %cd'
"== 4. API: 5xx count and non-request errors in the window (causes are redacted by design)"
docker logs $api --since $from --until $to 2>&1 | Select-String -Pattern '"statusCode":5\d\d' | Measure-Object | ForEach-Object { "5xx lines: $($_.Count)" }
docker logs $api --since $from --until $to 2>&1 | Select-String -SimpleMatch -Pattern '30548d67-3a45-4807-b3da-509e3ae5033e','78005215-6b01-4134-84cd-3e6e6991486c','f184c317-2b12-4eb0-be99-7b46af131c54','9b14fcf5-f0ae-4162-b1d1-e191f6e1a387','79ae724c-7cba-4759-be9d-19430395b336' | Select-Object -First 20
docker logs $api --since $from --until $to 2>&1 | Select-String -Pattern 'timeout exceeded|Transaction|P20\d\d|heap|unhandled|ECONN' | Select-Object -First 20
"== 5. Worker errors in the window"; if ($wrk) { docker logs $wrk --since $from --until $to 2>&1 | Select-String -Pattern '"level":(50|60)|error' | Select-Object -First 20 }
"== 6. PostgreSQL log: timeouts, locks, connection limits"
docker logs $pg --since $from --until $to 2>&1 | Select-String -Pattern 'timeout|lock|deadlock|too many|could not serialize|canceling statement|terminating|remaining connection slots' | Select-Object -First 40
"== 7. PostgreSQL limits and current use (non-sensitive settings only)"
docker exec $pg sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -AtF " | " -c "SELECT name, setting FROM pg_settings WHERE name IN (''max_connections'',''superuser_reserved_connections'',''statement_timeout'',''lock_timeout'',''idle_in_transaction_session_timeout'',''log_lock_waits'',''deadlock_timeout'') ORDER BY 1;" -c "SELECT coalesce(state,''(none)'') AS state, count(*) FROM pg_stat_activity GROUP BY 1 ORDER BY 2 DESC;" -c "SELECT count(*) AS total_connections FROM pg_stat_activity;"'
"== 8. Effective non-sensitive API pool settings (empty = default 2000 ms; pool max is fixed at 5 in code)"
docker exec $api printenv DB_HEALTH_TIMEOUT_MS
docker exec $api printenv LOG_LEVEL
docker inspect $api --format 'cpus={{.HostConfig.NanoCpus}} memory={{.HostConfig.Memory}}'
"== 9. Resource use now"; docker stats --no-stream $api $pg
"== 10. Reverse proxy: 5xx in access logs (upstream vs proxy)"
if ($px) { docker exec $px sh -c "grep -h '\" 50[0-9] ' /data/logs/proxy-host-*_access.log 2>/dev/null | tail -n 30; ls /data/logs 2>/dev/null | head -n 20" }
```

**What to look for:**

- (4)–(6) PostgreSQL shows no timeout or lock errors in the window, and the API shows the 5xx at the probe times → consistent with the locally confirmed pool-wait cause.
- (7) `max_connections` and the current total decide whether a larger pool is even possible.
- (2) `OOMKilled=true` or restarts would add a capacity cause.
- (3) confirms which revision production runs.

**Production configuration changes required for the corrections: none.**

## Owner deployment (existing procedure, `docs/deployment/docker-deployment.md` § Update)

Run on the production host in PowerShell. `$P` is the existing compose wrapper; it reads the operator env file and never prints it.

```powershell
Set-Location 'D:personalplanner-backend'
$P = '.deployplanner-compose.ps1'
git status --short            # expected: only the owner's local compose.yaml line
git pull --ff-only            # Backend -> 3c7bdbf
# Pull the Client checkout used to build the web image the same way (-> the latest origin/main).
# Take a backup first: docker-deployment.md section 7 (deploy/backup.sh needs a Linux shell, e.g. WSL).
& $P build
& $P run --rm migrate         # this batch adds no migration; the documented step stays
& $P up -d
& $P ps                        # api, web, proxy, postgres, clamav healthy; worker running
& $P exec api node -e "fetch('http://127.0.0.1:3000/health/ready').then(async r=>console.log(r.status,await r.text()))"
```

**Never** use `down -v`, `migrate reset`, `migrate dev` or `db push`.

**Single targeted recheck after deployment.** For both test accounts:

- `GET /api/v1/me/calendar/aggregate` with `from`/`to` dates, the account timezone and `limit=100`: no filter, `sourceKind=PROJECT` and `sourceKind=SOCIAL` must all return **200**.
- An authorized meeting appears **once**.

No production concurrency test. The existing `api-shared-roles.live.test.ts` targeted segment can do this with env-only credentials.
