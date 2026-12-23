import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ApiClient } from "@/api/client";
import { ApiHttpError } from "@/api/errors";
import { SocialError, type SocialRepository } from "../social-repositories";
import { createApiSocial } from "./api-social-repository";
import { liveSession } from "./live-support";

/*
 * Env-gated SEC-4 live journey (listed-revision block flow) against the LOCAL isolated Backend with synthetic accounts,
 * through the real adapter createApiSocial. API_LIVE_P07_ACCOUNTS = JSON { org, blocked, outsider, ... } of { email, password }.
 * LIVE_REPORT=<file> keeps the step log. Never run against production; never run automatically.
 */

type Account = { email: string; password: string };
const accountsPath = process.env.API_LIVE_P07_ACCOUNTS;
const accounts = accountsPath ? (JSON.parse(readFileSync(accountsPath, "utf8")) as Record<"org" | "blocked" | "outsider", Account>) : null;
const live = Boolean(process.env.API_LIVE_ORIGIN && process.env.API_LIVE_TRUSTED_ORIGIN && accounts);

const log: { step: string; result: string }[] = [];
const failures: string[] = [];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const detail = (error: unknown) =>
  error instanceof SocialError ? `${error.code}${error.reason ? ` ${error.reason}` : ""}` : error instanceof ApiHttpError ? `HTTP ${error.status} ${error.code ?? ""}` : String(error);
const fail = (step: string, why: string) => {
  log.push({ step, result: `FAIL ${why}` });
  failures.push(`${step}: ${why}`);
};
const check = (step: string, ok: boolean, text = "") => (ok ? log.push({ step, result: `PASS${text ? ` ${text}` : ""}` }) : fail(step, text || "check failed"));
async function must<T>(step: string, run: () => Promise<T>): Promise<T | undefined> {
  try {
    const value = await run();
    log.push({ step, result: "PASS" });
    return value;
  } catch (error) {
    fail(step, detail(error));
    return undefined;
  }
}

// A throttled request is not processed, so retrying it is exact. Also records the If-Match of every block POST.
const blockPosts: string[] = [];
const throttled = (client: ApiClient): ApiClient =>
  new Proxy(client, {
    get(target, prop, receiver) {
      if (prop !== "request") return Reflect.get(target, prop, receiver);
      return async (...args: unknown[]) => {
        const init = args[2] as { header?: Record<string, string> } | undefined;
        if (args[0] === "post" && args[1] === "/api/v1/social/blocks") blockPosts.push(init?.header?.["If-Match"] ?? "");
        for (let attempt = 0; ; attempt++) {
          try {
            return await (target.request as (...a: unknown[]) => Promise<unknown>)(...args);
          } catch (error) {
            if (!(error instanceof ApiHttpError && error.status === 429) || attempt >= 6) throw error;
            await sleep(Math.min(30_000, Math.max(3_000, (error.retryAfter ?? 5) * 1000)));
          }
        }
      };
    },
  });
async function patiently<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof ApiHttpError && error.status === 429) || attempt >= 6) throw error;
      await sleep(11_000);
    }
  }
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rawGet = async (client: ApiClient, path: string): Promise<any> => ((await (client as unknown as { request: (m: string, p: string) => Promise<{ data: unknown }> }).request("get", path)).data);

describe.skipIf(!live)("P07 SEC-4 listed-revision block flow (real adapter, scratch Backend)", () => {
  it("block / unblock / re-block, reload, cycles, stale recovery, inert", { timeout: 900_000 }, async () => {
    const mk = async (who: "org" | "blocked" | "outsider") => {
      const session = await patiently(() => liveSession(accounts![who]));
      const client = throttled(session.client);
      const me = (await rawGet(client, "/api/v1/auth/get-session")).user as { id: string; name: string };
      return { client, me: { id: me.id as string, name: me.name as string } };
    };
    const org = await mk("org");
    const blocked = await mk("blocked");
    const outsider = await mk("outsider");
    const repoOf = (s: { client: ApiClient; me: { id: string; name: string } }): SocialRepository => createApiSocial(s.client, s.me);
    const O = repoOf(org);
    const B = repoOf(blocked);
    const rows = async () => (await rawGet(org.client, "/api/v1/social/blocks?limit=100")).items as { id: string | null; targetUserId: string | null; active: boolean; revision: number }[];
    const rowOf = async () => (await rows()).find((r) => r.targetUserId === blocked.me.id);
    const activeIds = async (repo: SocialRepository) => (await repo.blocks.list()).map((b) => b.id);

    // Normalise: leave the pair unblocked.
    for (const entry of await O.blocks.list()) {
      const row = (await rows()).find((r) => r.id === entry.id);
      if (row?.targetUserId === blocked.me.id) await must("setup: unblock leftover block", () => O.blocks.unblock(entry.id));
    }
    const start = await rowOf();
    check("GET /social/blocks rows carry targetUserId", start === undefined || typeof start.targetUserId === "string", start ? `row rev ${start.revision} active=${start.active}` : "no row yet (never blocked)");

    // Cycle 1 on the live adapter.
    await must("block (fresh adapter, listed revision)", () => O.connections.block(blocked.me.id));
    let row = await rowOf();
    check("row is active after block", row?.active === true, `rev ${row?.revision}`);
    const id = row?.id;
    check("blocks.list shows the block", !!id && (await activeIds(O)).includes(id!));
    // Blocked requests stay inert.
    await must("blocked -> org: connection request while blocked is accepted silently", () => B.connections.request(accounts!.org.email, ""));
    check("org sees no incoming request or connection from blocked", !(await O.connections.requests()).some((r) => r.person.id === blocked.me.id) && !(await O.connections.list()).some((c) => c.person.id === blocked.me.id));
    check("blocked does not see org as a connection", !(await B.connections.list()).some((c) => c.person.id === org.me.id));
    if (id) await must("unblock", () => O.blocks.unblock(id));
    row = await rowOf();
    check("row inactive after unblock (inactive rows are listed with their revision)", row?.active === false, `rev ${row?.revision}`);
    check("blocks.list hides the inactive row", !(id && (await activeIds(O)).includes(id)));

    // Re-block with the same adapter, then three further cycles on fresh adapters (reload) and on the same one.
    await must("re-block (same adapter, cached revision)", () => O.connections.block(blocked.me.id));
    for (let round = 1; round <= 3; round += 1) {
      const fresh = repoOf(org); // reload: no remembered revision
      const entry = (await fresh.blocks.list())[0];
      if (entry) await must(`cycle ${round}: fresh adapter unblocks`, () => fresh.blocks.unblock(entry.id));
      const again = repoOf(org);
      const before = (await rowOf())?.revision;
      await must(`cycle ${round}: another fresh adapter blocks (listed revision ${before})`, () => again.connections.block(blocked.me.id));
      row = await rowOf();
      check(`cycle ${round}: row active, revision advanced`, row?.active === true && (before === undefined || row.revision > before), `rev ${before} -> ${row?.revision}`);
    }

    // Stale recovery: adapter A caches the revision, adapter B changes the record behind it.
    const A = repoOf(org);
    const other = repoOf(org);
    const cur = (await A.blocks.list())[0];
    if (cur) await must("stale: A unblocks (caches response revision)", () => A.blocks.unblock(cur.id));
    await must("stale: A re-blocks (cache hit)", () => A.connections.block(blocked.me.id));
    const live1 = (await other.blocks.list())[0];
    if (live1) await must("stale: B unblocks behind A's back", () => other.blocks.unblock(live1.id));
    const staleBefore = blockPosts.length;
    await must("stale: A blocks with its stale cached revision -> 409 -> one fresh read + retry", () => A.connections.block(blocked.me.id));
    const used = blockPosts.slice(staleBefore);
    check("stale: exactly two POSTs, the second with a different (listed) revision", used.length === 2 && used[0] !== used[1], `If-Match ${used.join(" then ")}`);
    row = await rowOf();
    check("stale: row active after recovery", row?.active === true, `rev ${row?.revision}`);
    check("stale: blocked remains inert", !(await B.connections.list()).some((c) => c.person.id === org.me.id));

    // Errors and isolation.
    await must("org: block a user id that does not exist -> refused", async () => {
      try {
        await O.connections.block(crypto.randomUUID());
        throw new Error("allowed");
      } catch (error) {
        if (error instanceof SocialError && ["not-found", "invalid", "forbidden"].includes(error.code)) return;
        throw error;
      }
    });
    const listed = await repoOf(outsider).blocks.list();
    check("outsider: blocks.list shows none of org's blocks", !listed.some((b) => b.id === row?.id));
    const outsiderRows = (await rawGet(outsider.client, "/api/v1/social/blocks?limit=100")).items as { targetUserId: string | null }[];
    check("outsider: raw list exposes none of org's targets", !outsiderRows.some((r) => r.targetUserId === blocked.me.id));

    // Leave the pair unblocked for the other journeys.
    const last = (await O.blocks.list())[0];
    if (last) await must("cleanup: unblock", () => O.blocks.unblock(last.id));

    const text = [...log.map((l) => `${l.result.padEnd(18)} ${l.step}`), "", `PASS ${log.filter((l) => l.result.startsWith("PASS")).length} · FAIL ${failures.length}`, ...failures].join("\n");
    if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, text);
    expect(failures).toEqual([]);
  });
});
