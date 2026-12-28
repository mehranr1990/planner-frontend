/* One virtual device: its own local database, its own cookie session, the real engine against the real server. */
import "fake-indexeddb/auto";
import { randomUUID } from "node:crypto";
import { openLocalDb } from "@/local/db";
import { createLocalRepositories } from "@/local/repos/create";
import { createLocalTaskRecurrences } from "@/local/repos/tasks/recurrence-repo";
import { makeRepoContext } from "@/local/repos/shared/context";
import { createSyncEngine, type CycleReport } from "@/local/sync/engine";
import { createSyncRegistry } from "@/local/sync/registry";
import { createHttpTransport } from "@/local/sync/transport";

const port = process.env.SYNC_LIVE_PORT;
const adminPort = process.env.SYNC_LIVE_ADMIN_PORT;
if (!port || !adminPort) throw new Error("Live sync tests need SYNC_LIVE_PORT and SYNC_LIVE_ADMIN_PORT (start tooling/sync-live/server.mjs)");
export const ORIGIN = `http://localhost:${port}`;
const API = `http://127.0.0.1:${port}`;

export async function admin(path: string): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${adminPort}${path}`, { method: "POST" });
  const text = await response.text();
  if (!response.ok) throw new Error(`admin ${path}: ${response.status} ${text}`);
  return text;
}

export interface Account {
  id: string;
  email: string;
  cookie: string;
}

export const PASSWORD = "synthetic-p18-password-123!";

async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  for (;;) {
    const response = await fetch(`${API}/api/v1/${path}`, { method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    if (response.status !== 429) return response;
    await sleep((Number(response.headers.get("Retry-After")) || 10) * 1000);
  }
}

export async function createAccount(): Promise<Account> {
  const email = `p18-${randomUUID()}@example.test`;
  const signUp = await post("auth/sign-up/email", { email, password: PASSWORD, name: "Sync fixture" });
  if (!signUp.ok) throw new Error(`sign-up ${signUp.status} ${await signUp.text()}`);
  const id = ((await signUp.json()) as { user: { id: string } }).user.id;
  await admin(`/verify?email=${encodeURIComponent(email)}`);
  return { id, email, cookie: await signIn(email) };
}

export async function signIn(email: string): Promise<string> {
  const login = await post("auth/sign-in/email", { email, password: PASSWORD });
  if (!login.ok) throw new Error(`sign-in ${login.status}`);
  return login.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
}

/** Plain REST call of the signed-in account (for what sync does not do: invitations, revocation). */
export async function rest(account: Account, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`${API}/api/v1/${path}`, {
    method,
    headers: { Origin: ORIGIN, Cookie: account.cookie, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : null) as Record<string, never>;
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type Fault = "none" | "offline" | "drop-push-response" | "fail-before-push";

export async function createDevice(account: Account, options: { now?: () => number; dbName?: string } = {}) {
  const profile = options.dbName ?? `dev-${randomUUID()}`;
  const db = await openLocalDb(profile);
  const state = { account, fault: "none" as Fault, clockSkew: 0 };
  const requests: string[] = [];
  const pushes: string[] = [];
  const syncFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    requests.push(url);
    const push = url.includes("/sync/push");
    if (state.fault === "offline") throw new TypeError("fetch failed (offline)");
    if (push && state.fault === "fail-before-push") {
      state.fault = "none";
      pushes.push(String(init?.body));
      throw new TypeError("fetch failed (killed before send)");
    }
    if (push) pushes.push(String(init?.body));
    const response = await fetch(url, { ...init, headers: { ...(init?.headers as Record<string, string>), Origin: ORIGIN, Cookie: state.account.cookie } });
    if (push && state.fault === "drop-push-response") {
      state.fault = "none";
      await response.arrayBuffer();
      throw new TypeError("fetch failed (response lost)");
    }
    return response;
  };
  // Browser storage is per device; without this every virtual device would share one.
  const storage = new Map<string, string>();
  const settings = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => void storage.set(key, value) };
  const registry = createSyncRegistry({ retentionPolicyVersion: async () => "synthetic-p18-project", settings });
  const newEngine = () =>
    createSyncEngine({
      db,
      registry,
      transport: createHttpTransport({ baseUrl: API, fetch: syncFetch }),
      sessionAccountId: async () => state.account.id,
      now: () => (options.now ?? Date.now)() + state.clockSkew,
    });
  let engine = newEngine();
  const repos = createLocalRepositories(db);
  const recurrences = createLocalTaskRecurrences(db, makeRepoContext());

  /** Runs one cycle, waiting out rate limits. */
  async function run(): Promise<CycleReport> {
    for (let waits = 0; ; waits++) {
      const report = await engine.runOnce();
      // Only the rate limit is waited out; any other backoff is a result the test must see.
      if (report.state !== "backoff" || report.reason !== "rate-limited" || waits >= 5) return report;
      console.log(`rate limited / backoff ${report.reason ?? ""}: waiting ${report.retryAfterSeconds}s`);
      await sleep((report.retryAfterSeconds ?? 5) * 1000);
    }
  }

  return {
    db,
    settings,
    repos,
    recurrences,
    state,
    requests,
    pushes,
    run,
    get engine() {
      return engine;
    },
    /** A new tab / restart over the same database. */
    restart() {
      engine = newEngine();
    },
    async turnOn() {
      const preview = await engine.preview(state.account.id);
      await engine.enable({ accountId: state.account.id, confirm: preview.action });
      return preview;
    },
  };
}
export type Device = Awaited<ReturnType<typeof createDevice>>;

const strip = (rows: Record<string, unknown>[], keys: string[]) =>
  rows
    .map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)).sort(([a], [b]) => (a < b ? -1 : 1))))
    .sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));

/** The user-visible synced state, comparable across devices (local bookkeeping removed). */
export async function snapshot(device: Device) {
  const all = async (name: string) => (await device.db.table(name).toArray()) as Record<string, unknown>[];
  return {
    tasks: strip(
      (await all("tasks")).map((t) => ({ id: t.id, title: t.title, status: t.status, date: t.date ?? null, time: t.time ?? null, deadline: t.deadline ?? null, priority: t.priority ?? null, description: t.description ?? null, series: t.recurrenceSeriesId ?? null })),
      [],
    ),
    goals: strip(
      (await all("captureGoals")).map((g) => ({
        id: g.id,
        title: g.title,
        lifecycle: g.lifecycle,
        notes: g.notes ?? null,
        due: g.dueDay ?? null,
        milestones: ((g.milestones as { id: string; title: string; doneDay: string | null }[] | undefined) ?? []).map((m) => `${m.id}:${m.title}:${m.doneDay !== null}`).sort(),
      })),
      [],
    ),
    areas: strip((await all("captureLifeAreas")).map((a) => ({ id: a.id, title: a.title })), []),
    series: strip((await all("taskRecurrences")).map((s) => ({ id: s.id, taskId: s.taskId, rule: s.rule, retired: s.retiredAt !== null })), []),
    occurrences: strip((await all("taskRecurrenceOccurrences")).map((o) => ({ id: o.id, taskId: o.taskId, state: o.state })), []),
    projects: strip((await all("projects")).filter((p) => p.deletedAt === undefined).map((p) => ({ id: p.id, name: p.name, key: p.key, status: p.status })), []),
    projectTasks: strip((await all("projectTasks")).map((t) => ({ id: t.id, title: t.title, priority: t.priority ?? null })), []),
  };
}

export async function invite(owner: Account, scopeId: string, member: Account) {
  const offered = (await rest(owner, "POST", `spaces/${scopeId}/invitations`, { kind: "MEMBERSHIP", memberRole: "MEMBER", recipient: { userId: member.id } }, { "Idempotency-Key": crypto.randomUUID() })) as unknown as {
    invitation: { id: string; revision: number };
  };
  const match = { "If-Match": `"${offered.invitation.revision}"` };
  const issued = (await rest(member, "POST", `invitations/${offered.invitation.id}/proof`, {}, match)) as unknown as { proof: string; revision: number };
  const accepted = (await rest(member, "POST", `invitations/${offered.invitation.id}/accept`, {}, { "If-Match": `"${issued.revision}"`, "X-Invitation-Proof": issued.proof })) as unknown as {
    membership: { id: string; revision: number };
  };
  return accepted.membership;
}

