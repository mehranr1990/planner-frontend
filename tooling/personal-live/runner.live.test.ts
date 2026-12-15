import { writeFileSync, mkdirSync } from "node:fs";
import { expect, it } from "vitest";
import { createApiClient } from "@/api/client";
import { signIn, signUp, getPersonalSpace, getSettings, signOut, sendVerificationEmail } from "@/features/auth/auth-api";
import { probeSession } from "@/api/session";
import { createApiTasksRepository } from "@/data/api/api-tasks-repository";
import { createDayPlans } from "@/data/api/api-day-plans";
import { createApiBlocksRepository } from "@/data/api/api-blocks-repository";
import { createApiHabitsRepository } from "@/data/api/api-habits-repository";
import { createApiGoalsRepository } from "@/data/api/api-goals-repository";
import { createApiInboxRepository } from "@/data/api/api-inbox-repository";
import { createApiBrainDumpRepository } from "@/data/api/api-brain-dump-repository";
import { createApiJournalRepository } from "@/data/api/api-journal-repository";
import { createApiFinanceRepository } from "@/data/api/api-finance-repository";
import { createApiReviewRepository } from "@/data/api/api-review-repository";
import { createApiInsightsRepository } from "@/data/api/api-insights-repository";
import { createApiFocus } from "@/data/api/api-focus";
import { createApiNotificationsRepository } from "@/data/api/api-notifications-repository";
import { createApiRemindersRepository } from "@/data/api/api-reminders-repository";
import { createApiRoutinesRepository } from "@/data/api/api-routines-repository";
import { createApiWorkingHoursRepository } from "@/data/api/api-working-hours-repository";
import { createApiTaskFilesRepository } from "@/data/api/api-task-files-repository";
import { createApiBillsRepository, createApiFinanceReportsRepository } from "@/data/api/api-bills-repository";
import { deletionStatus } from "@/features/auth/account-lifecycle-api";
import { getMe, listSessions } from "@/features/auth/auth-api";
import { createApiInvitationFeed } from "@/data/api/api-invitation-feed";
import { authenticatedWorkflows } from "./authenticated-workflows";
import { setPlannerTimeZone, APP_TIME_ZONE } from "@/lib/dates/zone";
import { supplementaryFixtures } from "./supplement";
import { recheck } from "./recheck";
import { remaining } from "./remaining";
import { finalChecks } from "./final-checks";
import { finish } from "./finish";
import { postRepair } from "./post-repair";

it("production Personal adapter verification", async () => {
  const origin = "https://planexa.ir:8443";
  const cookies = new Map<string, string>();
  const secondaryCookies = new Map<string, string>();
  const evidence: unknown[] = [];
  let queue = Promise.resolve();
  let nextRequestAt = 0;
  let workflow = "authentication";
  const makeFetch = (jar: Map<string, string>): typeof fetch => (input, init = {}) => {
    const call = queue.then(async () => {
      await new Promise(resolve => setTimeout(resolve, Math.max(0, nextRequestAt - Date.now())));
      nextRequestAt = Date.now() + 700;
      const url = new URL(String(input), origin);
      const headers = new Headers(init.headers);
      headers.set("Origin", origin);
      if (jar.size) headers.set("Cookie", [...jar].map(([key, value]) => `${key}=${value}`).join("; "));
      const requestStartedAt = new Date().toISOString();
      const response = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(30_000) });
      const cookieAttributes: string[] = [];
      for (const line of response.headers.getSetCookie()) {
        const [pair, ...attributes] = line.split(";");
        const index = pair.indexOf("=");
        const key = pair.slice(0, index).trim();
        const value = pair.slice(index + 1);
        if (!value || attributes.some(a => /^\s*Max-Age=0$/i.test(a))) jar.delete(key); else jar.set(key, value);
        cookieAttributes.push(attributes.map(value => value.trim()).join("; "));
      }
      evidence.push({ workflow, method: init.method, path: url.pathname, query: Object.fromEntries([...url.searchParams].filter(([key]) => ["id", "date", "from", "to", "weekStartDate", "limit", "grouping"].includes(key))), status: response.status, requestId: response.headers.get("X-Request-Id"), cookieAttributes, credentials: init.credentials, cache: init.cache, requestStartedAt, recordedAt: new Date().toISOString() });
      if (response.status === 429) {
        const retryAfter = response.headers.get("Retry-After");
        nextRequestAt = Math.max(nextRequestAt, Date.now() + (Number(retryAfter) || 60) * 1000);
      }
      return response;
    });
    queue = call.then(() => undefined, () => undefined);
    return call;
  };
  const client = createApiClient({ origin: "", fetch: makeFetch(cookies) });
  const secondary = createApiClient({ origin: "", fetch: makeFetch(secondaryCookies) });
  const fixtures: Record<string, unknown>[] = [];
  const steps: Record<string, unknown>[] = [];
  const step = async (name: string, run: () => Promise<void>) => {
    workflow = name;
    const first = evidence.length;
    try { await run(); steps.push({ name, result: "PASS", first, last: evidence.length - 1 }); }
    catch (error) { const e = error as { name?: string; code?: string; status?: number; message?: string }; steps.push({ name, result: "FAILED", first, last: evidence.length - 1, error: { name: e.name, code: e.code, status: e.status, message: e.message?.slice(0, 200) } }); }
    writeFileSync(`docs/personal-live-evidence/workflows${process.env.PERSONAL_LIVE_PHASE === "verify" ? "" : `-${process.env.PERSONAL_LIVE_PHASE}`}.json`, JSON.stringify({ steps, fixtures, requests: evidence }, null, 2));
    console.info(`[personal-live] ${steps.at(-1)!.result}: ${name}`);
  };
  mkdirSync("docs/personal-live-evidence", { recursive: true });
  try {
    if (process.env.PERSONAL_LIVE_PHASE === "anonymous") {
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
      const deps = { today: () => today };
      const tasks = createApiTasksRepository(client, { ...deps, dayPlans: createDayPlans(client) });
      const inbox = createApiInboxRepository(client);
      const reads: [string, () => Promise<unknown>][] = [
        ["profile", () => getMe(client)], ["settings", () => getSettings(client)], ["space provisioning", () => getPersonalSpace(client)], ["sessions", () => listSessions(client)],
        ["tasks and subtasks", () => tasks.list()], ["My Day", () => createDayPlans(client).get(today)], ["calendar", () => createApiBlocksRepository(client, { tasks }).listForDay(today)],
        ["habits", () => createApiHabitsRepository(client, deps).list()], ["goals", () => createApiGoalsRepository(client, { ...deps, tasks }).list()],
        ["inbox", () => inbox.list()], ["brain dump", () => createApiBrainDumpRepository(client, { ...deps, inbox }).page(today)],
        ["journal mood energy", () => createApiJournalRepository(client, deps).entry(today)], ["finance", () => createApiFinanceRepository(client, deps).monthSummary(today)],
        ["weekly review", () => createApiReviewRepository(client).get(today)], ["insights", () => createApiInsightsRepository(client).summary(today, "4w")],
        ["focus", () => createApiFocus(client).focusToday(today)], ["notifications", () => createApiNotificationsRepository(client).unreadCount()],
        ["notification preferences", () => createApiNotificationsRepository(client).preferences()], ["reminders", () => createApiRemindersRepository(client).list()],
        ["routines", () => createApiRoutinesRepository(client).list()], ["working hours", () => createApiWorkingHoursRepository(client).get()],
        ["capacity", () => createApiWorkingHoursRepository(client).capacity({ date: today })],
        ["attachments", () => createApiTaskFilesRepository(client).list("00000000-0000-4000-8000-000000000000")],
        ["bills", () => createApiBillsRepository(client).list(false)], ["finance reports", () => createApiFinanceReportsRepository(client).report(today, today)],
        ["account security", () => deletionStatus(client)], ["shared invitations", () => createApiInvitationFeed(client).list("project")],
      ];
      for (const [label, read] of reads) {
        workflow = label;
        try { await read(); evidence.push({ workflow, result: "UNEXPECTED unauthenticated success" }); }
        catch (error) { evidence.push({ workflow, result: "denial", status: (error as { status?: number }).status, code: (error as { code?: string }).code }); }
      }
      await queue;
      expect(evidence.filter((e: unknown) => (e as { result?: string }).result === "UNEXPECTED unauthenticated success")).toHaveLength(0);
      return;
    }
    if (process.env.PERSONAL_LIVE_PHASE === "register") {
      for (const [identity, emailKey, passwordKey] of [["client-1", "API_LIVE_EMAIL", "API_LIVE_PASSWORD"], ["client-2", "API_LIVE_SECOND_EMAIL", "API_LIVE_SECOND_PASSWORD"]]) {
        try {
          const user = await signUp(client, { name: `[QA] Personal verification ${identity}`, email: process.env[emailKey]!, password: process.env[passwordKey]!, callbackURL: `${origin}/verify-email` });
          evidence.push({ identity, registrationAccepted: true, userId: user?.id, emailVerified: user?.emailVerified });
        } catch (error) {
          evidence.push({ identity, registrationAccepted: false, status: (error as { status?: number }).status });
        }
      }
      return;
    }
    expect(await probeSession(client)).toBeNull();
    for (const [identity, emailKey, passwordKey] of [["client-1", "API_LIVE_EMAIL", "API_LIVE_PASSWORD"], ["client-2", "API_LIVE_SECOND_EMAIL", "API_LIVE_SECOND_PASSWORD"]]) {
      try {
        const accountClient = identity === "client-1" ? client : secondary;
        await signIn(accountClient, { email: process.env[emailKey]!, password: process.env[passwordKey]!, rememberMe: identity === "client-2" });
        const session = await probeSession(accountClient);
        const space = await getPersonalSpace(accountClient);
        const settings = await getSettings(accountClient);
        evidence.push({ identity, authenticated: true, userId: session?.user.id, spaceId: space?.id, timezone: settings.settings.timezone });
      } catch (error) {
        evidence.push({ identity, authenticated: false, status: (error as { status?: number }).status });
      }
    }
    expect(cookies.size, "Client 1 authenticated session required").toBeGreaterThan(0);
    const session = await probeSession(client);
    expect(session).not.toBeNull();
    const space = await getPersonalSpace(client);
    const { settings } = await getSettings(client);
    evidence.push({ sessionAvailable: Boolean(session), spaceAvailable: Boolean(space), timezone: settings.timezone, language: settings.locale, owner: session?.user.id, space: space?.id });
    setPlannerTimeZone(settings.timezone);
    if (["post-repair", "export-ready", "export-status"].includes(process.env.PERSONAL_LIVE_PHASE!)) {
      await postRepair(client, step, value => evidence.push(value));
    } else if (process.env.PERSONAL_LIVE_PHASE === "finish") {
      await finish(client, secondary, step, value => evidence.push(value), label => { workflow = label; });
    } else if (process.env.PERSONAL_LIVE_PHASE === "verification") {
      await sendVerificationEmail(client, { email: process.env.API_LIVE_EMAIL!, callbackURL: `${origin}/verify-email` });
      evidence.push({ emailVerificationRequest: "accepted; mailbox delivery and link handling not claimed" });
    } else if (process.env.PERSONAL_LIVE_PHASE === "final" || process.env.PERSONAL_LIVE_PHASE === "final-tail") {
      await finalChecks(client, secondary, createApiClient({ origin: "", fetch: makeFetch(new Map()) }), step, value => evidence.push(value), label => { workflow = label; });
    } else if (process.env.PERSONAL_LIVE_PHASE === "remaining") {
      await remaining(client, step, value => evidence.push(value));
    } else if (process.env.PERSONAL_LIVE_PHASE === "recheck") {
      await recheck(client, createApiClient({ origin: "", fetch: makeFetch(new Map()) }), step, fixtures);
    } else if (process.env.PERSONAL_LIVE_PHASE === "supplement") {
      await supplementaryFixtures(client, value => evidence.push(value), label => { workflow = label; });
    } else await authenticatedWorkflows({ client, secondary: secondaryCookies.size ? secondary : undefined, step, fixtures });
    if (secondaryCookies.size) { await signOut(secondary); expect(await probeSession(secondary)).toBeNull(); }
    await signOut(client);
    expect(await probeSession(client)).toBeNull();
  } finally {
    for (const [accountClient, jar] of [[client, cookies], [secondary, secondaryCookies]] as const) {
      if (jar.size) await signOut(accountClient).catch((error: { status?: number }) => evidence.push({ cleanupSignOutFailed: true, status: error.status }));
    }
    await queue;
    writeFileSync(`docs/personal-live-evidence/${({ register: "registration", anonymous: "anonymous", supplement: "supplement", recheck: "recheck", remaining: "remaining", final: "final", "final-tail": "final-tail", verification: "verification", finish: "finish", "post-repair": "post-repair", "export-ready": "export-ready", "export-status": "export-status" } as Record<string, string>)[process.env.PERSONAL_LIVE_PHASE!] ?? "session"}.json`, JSON.stringify(evidence, null, 2));
    setPlannerTimeZone(APP_TIME_ZONE);
  }
});
