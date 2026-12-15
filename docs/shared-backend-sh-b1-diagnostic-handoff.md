# SH-B1 (and SH-B2) — Backend diagnostic handoff

Date: 2026-12-15. Read-only source and configuration review of `planner-backend` `abdab4f`. **No Backend change, no restart, no production reconfiguration and no repeat of the 50-request probe.**

**SH-B1 — ROOT CAUSE UNCONFIRMED; PRODUCTION LOGS REQUIRED.**

## 1. Affected operations

Observed with HTTP 500 `INTERNAL_ERROR`, deployed `https://planexa.ir:8443`, one signed-in user:

| Operation | Context |
|---|---|
| `GET /api/v1/projects/{id}/access/me` | parallel burst |
| `GET /api/v1/teams/{id}/access/me` | parallel burst |
| `GET /api/v1/companies/{id}/contexts/{scopeId}/access/me` | parallel burst |
| `GET /api/v1/projects/{id}/members` | single read, **just after** a burst |
| project leave (`ProjectRepository.members.leave`) | single mutation, **just after** a burst |

## 2. Failed request IDs and UTC time windows

Exact per-request timestamps were not recorded, only the run start times. Search each window (2026-12-14, UTC).

| Window (UTC) | Source | Request IDs (examples) |
|---|---|---|
| 21:50:40–21:52:00 | probe, full run (`meetings.sources()`) | not captured (5xx logging added afterwards) |
| 21:54:25–21:55:30 | probe, targeted run 1 | `30548d67-3a45-4807-b3da-509e3ae5033e`, `e1978bfb-29b8-41fa-ac11-d0a471993020`, `6079ed1e-cd7b-48b5-9174-0dd389335fe2`, `d41f69f8-fc04-4ca7-82c0-1c741a2c8097`, `943676a3-4fe9-4873-8b8e-dc8face1945f`, `a5595960-f599-4c64-ac00-c29bcac789ef` |
| about 21:55:30–21:58:00 | read-only fetch diagnostic, round 1 (50 parallel) | `78005215-6b01-4134-84cd-3e6e6991486c`, `5170ba68-ff30-4cb8-8fb7-fb3d985fb943`, `2c04d151-509e-4d1b-a317-a79118d0409f`, `bed92f71-00a4-41d6-a6ff-aade91cd3ab3` |
| same, round 2 | read-only fetch diagnostic | `f34a6e20-c471-493c-8ea2-e64d1cee5dd6`, `9f81bc25-eb22-4940-a883-9e8ba6354c83`, `6da55d37-c4fd-45f5-90e8-b1b3d856838c`, `fdbda766-8850-4d7b-816b-8e02bd558c79` |
| 21:58:07–21:59:30 | probe, targeted run 2 (incl. members 500 and leave 500) | `f184c317-2b12-4eb0-be99-7b46af131c54`, `9b14fcf5-f0ae-4162-b1d1-e191f6e1a387` (members), `3546a726-c37e-4603-b68a-0c1d092d2ffd`; the full list is in [shared-live-evidence/discovery-2026-12-15.txt](shared-live-evidence/discovery-2026-12-15.txt) |

## 3. Observed concurrency and failure rates

| Pattern | Requests | 500s |
|---|---|---|
| sequential `access/me`, 27 projects | 27 | 0 |
| parallel, 27 projects only | 27 | 0 |
| parallel, 50 (27 projects + 9 teams + 14 companies), round 1 | 50 | **13** (26%) |
| parallel, 50, round 2 (seconds later) | 50 | **26** (52%) |
| **after the Client fix SH-C1** (at most 4 in flight), 2 paced runs at 22:14Z and 22:17Z | ~50 each | **0** |

The failure rate rose between consecutive bursts, and single requests failed right after a burst. That suggests queued work outlived the burst. This is an observation, not a cause.

## 4. Source and configuration findings (read-only)

| Finding | Where |
|---|---|
| The pg pool of each API process is fixed at **`max: 5`**. | `apps/api/src/platform/database/database.service.ts:16` |
| The pool's `connectionTimeoutMillis`, `query_timeout` and `statement_timeout` all use **`DB_HEALTH_TIMEOUT_MS`** (default **2000 ms**; compose does not set it). | `database.service.ts:17-19`, `bootstrap/environment.ts:32-37`, `compose.yaml` |
| Prisma interactive transactions: `timeout: 15000`; **`maxWait` not set**, so Prisma's default of 2000 ms applies. | `database.service.ts:25` |
| Every `access/me` runs `kernel.run` → `db.client.$transaction(...)`. Each request takes **lock steps on the caller's own account and identity** (`accounts`, `identity.lock`) and custody locks, with `lock_timeout 5s` and a per-transaction `statement_timeout`. Up to 3 attempts within a 30 s budget. | `modules/spaces/application/shared-kernel.service.ts:3245-3262`, `project-overview.service.ts:32` |
| Error mapping: `P2034` → 409, `P2024`/`P1001`/`P1002`/`P1017` → 503, `P2025` → 404. **`P2028` (cannot start a transaction within `maxWait`), driver-adapter pool-wait errors and PostgreSQL `57014` (statement timeout) / `55P03` (lock timeout) are not mapped**, so they become a generic 500. | `platform/database/persistence-error.ts`, `bootstrap/api-exception.filter.ts` |
| **Logs hide the cause:** the pino `err` serializer emits only `{ type: 'RequestError' }`. API logs show the requestId and status 500 but not the exception class or code. | `platform/observability/logging.ts:55-62` |
| The API container is limited to `cpus: 1.0` and `mem_limit: 512m`; one API replica. | `compose.yaml` (api service) |

## 5. Ranked hypotheses (all unconfirmed)

1. **Transaction start wait exceeded (P2028).** About 50 concurrent `kernel.run` transactions compete for 5 pooled connections, and those waiting longer than Prisma's 2 s `maxWait` fail. P2028 is unmapped, so the result is 500. It fits the 0% sequential vs 26–52% burst pattern.
2. **Pool connection wait (driver adapter) exceeded the 2 s `connectionTimeoutMillis`.** Same mechanism at the pg-pool layer; also unmapped.
3. **Lock contention on the caller's own account and identity row.** All 50 requests lock the same user, so they serialize behind each other. A `lock_timeout` (5 s), or a statement timeout derived from the shrinking budget, can fire and is unmapped. This would explain why the failure rate rose in round 2 and why single requests and a mutation failed shortly after.
4. **CPU saturation of the single 1-CPU API container**, which lengthens every transaction and amplifies 1–3.
5. **PostgreSQL `max_connections` or proxy timeout:** less likely. The 500 carries the API's JSON envelope and requestId, so it came from the API, not from the proxy.

## 6. Read-only diagnostic commands (owner, Windows production host, PowerShell)

The compose project name is `mehran-planner` (`compose.yaml` `name:`). Default container names are `mehran-planner-api-1`, `mehran-planner-postgres-1` and `mehran-planner-proxy-1`. Confirm them with step 1 first. **None of these commands prints a secret or modifies anything.**

```powershell
# 1. Containers, restarts, OOM kills (confirm the names used below)
docker ps -a --filter "name=mehran-planner" --format "table {{.Names}}\t{{.Status}}\t{{.Image}}"
docker inspect mehran-planner-api-1 --format "OOMKilled={{.State.OOMKilled}} Restarts={{.RestartCount}} StartedAt={{.State.StartedAt}}"

# 2. Running image vs repository (is production at abdab4f?)
docker inspect mehran-planner-api-1 --format "{{.Image}} created {{.Created}}"
docker image inspect mehran-planner/api:local --format "{{.Id}} {{.Created}}"

# 3. API log lines for the failing request ids (cause is redacted by design; confirms timing and status)
$ids = '30548d67-3a45-4807-b3da-509e3ae5033e','78005215-6b01-4134-84cd-3e6e6991486c','f184c317-2b12-4eb0-be99-7b46af131c54','9b14fcf5-f0ae-4162-b1d1-e191f6e1a387'
docker logs mehran-planner-api-1 --since 2026-12-14T21:50:00Z --until 2026-12-14T22:00:00Z 2>&1 | Select-String -SimpleMatch -Pattern $ids
#    Count failures and look for any non-request error lines in that window:
docker logs mehran-planner-api-1 --since 2026-12-14T21:50:00Z --until 2026-12-14T22:00:00Z 2>&1 | Select-String -Pattern '"statusCode":500' | Measure-Object
docker logs mehran-planner-api-1 --since 2026-12-14T21:50:00Z --until 2026-12-14T22:00:00Z 2>&1 | Select-String -Pattern 'Transaction|timeout|pool|ECONN|heap|unhandled' | Select-Object -First 40

# 4. PostgreSQL log for the same window: statement / lock timeouts, connection limits (decisive for H1-H3)
docker logs mehran-planner-postgres-1 --since 2026-12-14T21:50:00Z --until 2026-12-14T22:00:00Z 2>&1 | Select-String -Pattern 'timeout|lock|deadlock|too many|could not serialize|canceling statement|terminating' | Select-Object -First 60

# 5. PostgreSQL limits and current connection use (read-only queries; credentials come from the container env, never printed)
docker exec mehran-planner-postgres-1 sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SHOW max_connections; SHOW log_lock_waits; SHOW log_min_error_statement; SELECT coalesce(state, ''(none)''), count(*) FROM pg_stat_activity GROUP BY 1 ORDER BY 2 DESC;"'

# 6. Non-secret API runtime settings (empty output = default 2000 ms)
docker exec mehran-planner-api-1 printenv DB_HEALTH_TIMEOUT_MS LOG_LEVEL NODE_ENV

# 7. Current resource use of the API and database containers
docker stats --no-stream mehran-planner-api-1 mehran-planner-postgres-1

# 8. Proxy access log: did the 500s originate upstream (API)? (path inside the NPM container may differ; read-only grep)
docker exec mehran-planner-proxy-1 sh -c "grep -h ' 500 ' /data/logs/proxy-host-*_access.log 2>/dev/null | tail -n 40"
```

**Interpreting the results:**

- PostgreSQL `canceling statement due to statement timeout` or `lock timeout` lines inside the window → **H3** (or H1/H2 through the short budget).
- No PostgreSQL errors, and a near-idle `pg_stat_activity` → the failures happened before a connection was obtained → **H1/H2**.
- High CPU in step 7 during normal use, or `OOMKilled=true` / restarts in step 1 → **H4**.
- Step 2 shows whether production runs the reviewed revision.

## 7. Minimum correction per cause (only once it is confirmed)

| Confirmed cause | Minimum correction (needs owner approval) |
|---|---|
| H1 / H2 (pool or transaction-start wait) | Give the pool and transactions their **own** wait settings instead of `DB_HEALTH_TIMEOUT_MS` (2 s) and Prisma's default `maxWait`. Map the **established** overload errors (P2028, pool-wait timeout) to 503 with `Retry-After`. Size the pool against `max_connections`. |
| H3 (self lock contention) | Avoid exclusive locks on the caller's own account and identity row for **read-only** `access/me` (shared or no lock). Map lock-timeout `55P03` to an explicit retryable status only after that is established. |
| H4 (CPU) | Capacity decision (CPU limit or replicas). Not a code change. |
| Any | Add the **non-sensitive** Prisma/PostgreSQL error *code* (never the message) to the 500 log line, so the next incident is diagnosable. |

The Client already avoids the trigger: SH-C1 keeps at most 4 requests in flight. **This mitigates SH-B1 but does not resolve it.** Other Client fan-outs (Social directory, Company departments) and other users or devices can still produce bursts.

---

## SH-B2 (new, found during the paced verification): unified calendar returns 404

`GET /api/v1/me/calendar/aggregate` returns **404 `NOT_FOUND`** for **both** test accounts, using the Personal Calendar's exact query (`from`/`to` dates + `timezone` + `limit=100`). Request ids: `79ae724c-7cba-4759-be9d-19430395b336`, `2e02d728-58f7-451a-bd50-973904d2082d` (2026-12-14 about 22:18Z).

**Read-only bisection by `sourceKind`:**

- PERSONAL, TEAM, COMPANY, MEETING → **200**
- **PROJECT → 404**, **SOCIAL → 404**, no filter → 404

The route exists (`personal-aggregation.module.ts:52`, registered unconditionally). The service throws no 404 itself, so a 404 thrown by a sub-read propagates and fails the whole response.

- **Candidates (unconfirmed):** a task source in an archived or left project (`work.collect`), or a Social activity in a deleted group (`social.items` → `SocialPlanningService`).
- **Not the cause:** meetings were checked and rejected; every listed meeting is readable.

**Impact:**

- The live Personal Calendar's external layer (`use-calendar-data.ts`) and My Day commitments (`my-day-commitments.tsx`) show an error for any user who has archived or left a project or had a Social group deleted. These are ordinary lifecycle events, not only test churn.
- Meeting calendar projection could not be verified (§ audit).

**Read-only diagnostics:**

```powershell
docker logs mehran-planner-api-1 --since 2026-12-14T22:15:00Z --until 2026-12-14T22:25:00Z 2>&1 | Select-String -SimpleMatch -Pattern '79ae724c-7cba-4759-be9d-19430395b336','2e02d728-58f7-451a-bd50-973904d2082d'
```

Because exception details are redacted, the decisive step is a **local** reproduction with the same lifecycle states (archive a project with tasks; delete a Social group with an activity, then call the aggregate). No production write is needed.

**Minimum correction (once confirmed):** the aggregate skips, or marks as unavailable, a section item the caller can no longer read, instead of failing the whole response. No contract change, and no broadened access.

**SH-B2 — ROOT CAUSE UNCONFIRMED; LOCAL REPRODUCTION OR PRODUCTION LOGS REQUIRED.**
