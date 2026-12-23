import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { typedAs, type ApiClient } from "@/api/client";
import type { paths } from "@/api/generated/openapi-p6-messaging";
import { createApiMessaging } from "../api/api-messaging-repository";
import { liveConfigured, liveSession } from "../api/live-support";
import type { MessagingRepository } from "../messaging-repositories";
import type { Sh2Repository } from "./sh2";

/*
 * P08 SH-2 live journey (scratch Backend): search, edit history, media search and media revisions through the
 * REAL adapter the UI uses (repo.shared.sh2). Accounts P08_ACCOUNTS = { accounts: [A,B,C,D] }.
 *  A = author/owner of a group, B = member, C = member later removed, D = outsider.
 * Lines: PASS / FAIL / INFO / POLICY-BLOCKED. Report: LIVE_REPORT.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function pacedFetch(real: typeof fetch): typeof fetch {
  let queue: Promise<unknown> = Promise.resolve();
  return (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const run = async () => {
      if (url.includes("/api/v1/auth/sign-in")) await sleep(4_000);
      const response = await real(input, init);
      if (response.status !== 429) return response;
      await sleep(Number(response.headers.get("Retry-After") ?? "10") * 1000 + 2_000);
      return real(input, init);
    };
    const result = queue.then(run, run);
    queue = result.catch(() => undefined);
    return result;
  };
}

const lines: string[] = [];
const say = (tag: string, text: string) => lines.push(`${tag.padEnd(14)} ${text}`);
const reasonOf = (error: unknown) => (error as { code?: string }).code ?? String(error);
const detailOf = (error: unknown) => `${reasonOf(error)}${(error as Error).message ? ` (${(error as Error).message})` : ""}`;
async function ok<T>(step: string, run: () => Promise<T>, info?: (value: T) => string): Promise<T | undefined> {
  try {
    const value = await run();
    say("PASS", `${step}${info ? ` — ${info(value)}` : ""}`);
    return value;
  } catch (error) {
    say("FAIL", `${step} — ${detailOf(error)}`);
    return undefined;
  }
}
async function check(step: string, run: () => Promise<string | true>) {
  try {
    const result = await run();
    say(result === true ? "PASS" : "FAIL", result === true ? step : `${step} — ${result}`);
  } catch (error) {
    say("FAIL", `${step} — ${detailOf(error)}`);
  }
}
async function refused(step: string, run: () => Promise<unknown>, reasons: string[]) {
  try {
    const value = await run();
    say("FAIL", `${step} — allowed (expected ${reasons.join("/")}): ${JSON.stringify(value).slice(0, 160)}`);
  } catch (error) {
    const reason = reasonOf(error);
    say(reasons.includes(reason) ? "PASS" : "FAIL", `${step} — refused as ${reason}${reasons.includes(reason) ? "" : ` (expected ${reasons.join("/")})`}`);
  }
}

type Account = { email: string; password: string; userId: string; name: string };
const accounts = process.env.P08_ACCOUNTS ? (JSON.parse(readFileSync(process.env.P08_ACCOUNTS, "utf8")) as { accounts: Account[] }).accounts : undefined;
const login = (account: Account) => ({ email: account.email, password: account.password });
async function who(client: ApiClient) {
  const { data } = await (client as unknown as { request: (m: "get", p: string) => Promise<{ data: { user: { id: string; name: string } } }> }).request("get", "/api/v1/auth/get-session");
  return { id: data.user.id, name: data.user.name };
}
const dayOf = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!liveConfigured || !accounts || accounts.length < 4)("SH-2 search, history and media search (live)", () => {
  it("author history, scoped search, paging, removed member, outsider, media", { timeout: 1_200_000 }, async () => {
    vi.stubGlobal("fetch", pacedFetch(globalThis.fetch));
    const [accA, accB, accC, accD] = accounts!;
    const ends: (() => void)[] = [];
    const signIn = async (account: Account) => {
      const session = await liveSession(login(account));
      ends.push(session.end);
      return session;
    };
    const make = async (session: { client: ApiClient }, account: Account) => {
      const repo = createApiMessaging(session.client, { id: (await who(session.client)).id, name: account.name });
      if (!repo.shared) throw new Error("no shared repository");
      return { repo, sh: repo.shared.sh2 as Sh2Repository, raw: typedAs<paths>(session.client) };
    };
    const stamp = `sh2${Date.now().toString(36).slice(-6)}`;
    const send = (repo: MessagingRepository, cid: string, body: string) => repo.messages.send(cid, { clientOpId: crypto.randomUUID(), body });

    try {
      const [a, b, c, d] = [await make(await signIn(accA!), accA!), await make(await signIn(accB!), accB!), await make(await signIn(accC!), accC!), await make(await signIn(accD!), accD!)];
      // ── Fixture: group of A + B + C ──
      const cid = await ok("fixture: A creates group with B and C", () => a.repo.conversations.create({ personIds: [accB!.userId, accC!.userId], name: `${stamp} crew`, clientOpId: crypto.randomUUID() }), (id) => id.slice(0, 8));
      if (!cid) throw new Error("no conversation");
      for (const [who2, repo] of [["B", b.repo], ["C", c.repo]] as const) {
        const pending = (await repo.conversations.invitations()).find((i) => i.conversationId === cid);
        if (pending) await ok(`fixture: ${who2} accepts invitation`, () => repo.conversations.respondInvitation(pending, true));
        else say("INFO", `fixture: ${who2} is a member without an invitation step`);
      }

      const m1 = await ok("A posts alpha (with a link)", () => send(a.repo, cid, `${stamp} alpha https://example.test/doc`));
      const m2 = await ok("A posts beta", () => send(a.repo, cid, `${stamp} beta`));
      const m3 = await ok("B posts bravo", () => send(b.repo, cid, `${stamp} bravo`));
      const m4 = await ok("C posts charlie", () => send(c.repo, cid, `${stamp} charlie`));
      if (!m1 || !m2 || !m3 || !m4) throw new Error("messages missing");
      await ok("A edits alpha (1)", () => a.repo.messages.edit(m1.id, `${stamp} alpha edited once https://example.test/doc`));
      await ok("A edits alpha (2)", () => a.repo.messages.edit(m1.id, `${stamp} alpha edited twice https://example.test/doc`));
      await ok("C edits charlie (1)", () => c.repo.messages.edit(m4.id, `${stamp} charlie edited`));

      // ── Revisions ──
      const hist = await ok("A reads its own alpha history", () => a.sh.messageRevisions(cid, m1.id), (p) => `${p.items.length} items ${JSON.stringify(p.items.map((r) => [r.revision, r.text.slice(stamp.length + 1)]))} hasMore=${p.hasMore}`);
      if (hist) {
        await check("alpha history has the earlier versions, in server order, and not the current text", async () => {
          const texts = hist.items.map((r) => r.text);
          if (texts.some((t) => t.endsWith("edited twice https://example.test/doc"))) return `current text appears in history: ${JSON.stringify(texts)}`;
          return hist.items.length === 2 ? true : `expected 2 prior versions, got ${hist.items.length}`;
        });
      }
      await ok("A reads beta history (never edited) — honest empty", () => a.sh.messageRevisions(cid, m2.id), (p) => `${p.items.length} items`);
      await refused("B (member, not author) reads A's alpha history", () => b.sh.messageRevisions(cid, m1.id), ["forbidden"]);
      await refused("A reads B's bravo history (A is group owner, not author)", () => a.sh.messageRevisions(cid, m3.id), ["forbidden"]);
      await refused("D (outsider) reads alpha history", () => d.sh.messageRevisions(cid, m1.id), ["forbidden", "not-found"]);
      await refused("A reads history of a random message id", () => a.sh.messageRevisions(cid, crypto.randomUUID()), ["not-found", "forbidden"]);
      await refused("A reads alpha history through the MEDIA endpoint (text message)", () => a.sh.mediaRevisions(cid, m1.id), ["forbidden", "not-found"]);

      // Revision paging with limit=1 through the raw endpoint (the adapter pages with 100)
      await check("revision cursor paging (limit=1) returns each revision once", async () => {
        const seen: number[] = [];
        let cursor: string | undefined;
        for (let guard = 0; guard < 5; guard++) {
          const page = (await a.raw.request("get", "/api/v1/conversations/{id}/message-details/{messageId}/revisions", { path: { id: cid, messageId: m1.id }, query: { limit: 1, ...(cursor ? { cursor } : {}) } })).data;
          seen.push(...page.items.map((r) => r.revision));
          if (!page.hasMore || !page.nextCursor) break;
          cursor = page.nextCursor;
        }
        return new Set(seen).size === seen.length && seen.length === 2 ? true : `revisions seen ${JSON.stringify(seen)}`;
      });

      // ── Search scope and filters ──
      const found = async (repo: Sh2Repository, query: Parameters<Sh2Repository["searchPage"]>[0]) => (await repo.searchPage(query)).items;
      await check("A finds alpha/beta/bravo/charlie by the stamp", async () => ((await found(a.sh, { q: stamp })).length === 4 ? true : `got ${(await found(a.sh, { q: stamp })).length}`));
      await check("B finds A's alpha with its current (edited) text", async () => {
        const hits = await found(b.sh, { q: "edited twice" });
        return hits.length === 1 && hits[0]!.messageId === m1.id && hits[0]!.authorName === accA!.name ? true : `hits=${JSON.stringify(hits.map((h) => [h.messageId.slice(0, 8), h.authorName]))}`;
      });
      await check("old text is NOT searchable (search sees current text only)", async () => ((await found(a.sh, { q: "alpha edited once" })).length === 0 ? true : "old version found"));
      await check("outsider D search does not surface the group's messages", async () => ((await found(d.sh, { q: stamp })).length === 0 ? true : "LEAK"));
      await check("outsider D search scoped to A's conversation returns nothing (no leak, no existence hint)", async () => {
        try {
          return (await found(d.sh, { q: stamp, conversationId: cid })).length === 0 ? true : "LEAK";
        } catch (error) {
          say("INFO", `D scoped search refused as ${reasonOf(error)}`);
          return true;
        }
      });
      await check("has=link finds only the link message", async () => {
        const hits = await found(a.sh, { q: stamp, has: "link" });
        return hits.length === 1 && hits[0]!.messageId === m1.id ? true : `got ${hits.length}`;
      });
      const rosterA = await ok("A reads the conversation roster (sender filter)", () => a.sh.roster(cid), (r) => r.map((p) => `${p.name}${p.you ? "*" : ""}`).join(","));
      const bMember = rosterA?.find((p) => p.name === accB!.name);
      if (bMember)
        await check("fromMemberId=B finds only B's message", async () => {
          const hits = await found(a.sh, { q: stamp, conversationId: cid, fromMemberId: bMember.memberId });
          return hits.length === 1 && hits[0]!.messageId === m3.id ? true : `got ${hits.length}`;
        });
      await check("after=tomorrow finds nothing; before=yesterday finds nothing; today..today finds all 4", async () => {
        const future = await found(a.sh, { q: stamp, after: dayOf(2) });
        const past = await found(a.sh, { q: stamp, before: dayOf(-2) });
        const today = await found(a.sh, { q: stamp, after: dayOf(0), before: dayOf(0) });
        return future.length === 0 && past.length === 0 && today.length === 4 ? true : `future=${future.length} past=${past.length} today=${today.length}`;
      });
      await refused("search q of 1 character is invalid", () => a.sh.searchPage({ q: "a" }), ["invalid"]);
      await refused("search with a random conversationId filter", async () => {
        const hits = await found(a.sh, { q: stamp, conversationId: crypto.randomUUID() });
        if (hits.length) return hits;
        throw Object.assign(new Error("empty"), { code: "empty" });
      }, ["empty"]);
      const persian = await ok("A posts a Persian message", () => send(a.repo, cid, `${stamp} جلسه فردا ساعت ۱۰`));
      if (persian) await check("Persian query finds the Persian message", async () => ((await found(b.sh, { q: "جلسه فردا" })).some((h) => h.messageId === persian.id) ? true : "not found"));

      // ── Cursor paging, no duplicates ──
      const pageStamp = `${stamp}pg`;
      for (let i = 1; i <= 7; i++) await send(a.repo, cid, `${pageStamp} page message ${i}`);
      await check("cursor paging limit=3 over 7 messages: no duplicates, none missing, pages end", async () => {
        const seen: string[] = [];
        let cursor: string | undefined;
        let pages = 0;
        for (; pages < 6; pages++) {
          const page = await a.sh.searchPage({ q: pageStamp, limit: 3, ...(cursor ? { cursor } : {}) });
          seen.push(...page.items.map((i) => i.messageId));
          if (!page.nextCursor) break;
          cursor = page.nextCursor;
        }
        return new Set(seen).size === seen.length && seen.length === 7 ? true : `seen ${seen.length} unique ${new Set(seen).size} pages ${pages + 1}`;
      });

      // ── Media search and media revisions ──
      await ok("A media-search by caption/file name (text messages included by the server)", () => a.sh.mediaSearch(cid, { q: stamp }), (p) => `${p.items.length} items kinds=${[...new Set(p.items.map((i) => i.kind))].join(",")} hasMore=${p.hasMore}`);
      await ok("A media-search with no matches is an empty page", () => a.sh.mediaSearch(cid, { q: `nomatch${stamp}` }), (p) => `${p.items.length} items`);
      await ok("A browses the media timeline (pinned/mentions view source)", () => a.sh.mediaBrowse(cid), (p) => `${p.items.length} items, MEDIA=${p.items.filter((i) => i.kind === "MEDIA").length}, pinned=${p.items.filter((i) => i.pinned).length}`);
      await ok("B media-search sees the same group", () => b.sh.mediaSearch(cid, { q: stamp }), (p) => `${p.items.length} items`);
      await refused("D (outsider) media-search", () => d.sh.mediaSearch(cid, { q: stamp }), ["forbidden", "not-found"]);
      await refused("D (outsider) media timeline", () => d.sh.mediaBrowse(cid), ["forbidden", "not-found"]);
      await refused("A media revisions of a random message id", () => a.sh.mediaRevisions(cid, crypto.randomUUID()), ["not-found", "forbidden"]);
      await refused("D (outsider) media revisions", () => d.sh.mediaRevisions(cid, m1.id), ["forbidden", "not-found"]);
      say("POLICY-BLOCKED", "media-message success paths (file media with READY attachment, media-revisions with captions, pinned/mention media): the scratch Backend runs MALWARE_SCANNER=disabled, which refuses attachment completion (403) by design, so no media message can exist; empty/filter/refusal paths verified above");
      // Pin A's alpha: text pins must not show up as media
      await ok("A pins alpha (text); media browse still lists no pinned MEDIA", async () => {
        await a.repo.messages.pin(m1.id, true);
        const page = await a.sh.mediaBrowse(cid);
        const pinnedMedia = page.items.filter((i) => i.kind === "MEDIA" && i.pinned).length;
        if (pinnedMedia) throw new Error(`pinned media ${pinnedMedia}`);
        return page.items.filter((i) => i.pinned).length;
      }, (n) => `pinned entries in timeline=${n}`);

      // ── Deleted message ──
      await ok("A deletes beta for everyone", () => a.repo.messages.deleteForEveryone(m2.id));
      await refused("A reads history of the deleted beta", () => a.sh.messageRevisions(cid, m2.id), ["not-found", "forbidden"]);
      await check("deleted beta is no longer searchable by B", async () => ((await found(b.sh, { q: `${stamp} beta` })).length === 0 ? true : "still found"));
      await ok("A deletes alpha (edited twice) for everyone", () => a.repo.messages.deleteForEveryone(m1.id));
      await refused("A reads history of the deleted alpha (edits must not stay readable)", () => a.sh.messageRevisions(cid, m1.id), ["not-found", "forbidden"]);
      await check("deleted alpha content is not searchable by A or B", async () => ((await found(a.sh, { q: "edited twice" })).length + (await found(b.sh, { q: "edited twice" })).length === 0 ? true : "still found"));

      // ── Removed member ──
      await ok("C (author, edited once) reads own charlie history before removal", () => c.sh.messageRevisions(cid, m4.id), (p) => `${p.items.length} items`);
      await ok("A removes C", async () => {
        const person = (await a.repo.conversations.participants(cid)).find((p) => p.name === accC!.name);
        if (!person) throw new Error("C not in the roster");
        await a.repo.conversations.removePerson(cid, person.id);
      });
      await refused("removed C reads own charlie history", () => c.sh.messageRevisions(cid, m4.id), ["forbidden", "not-found"]);
      await refused("removed C reads B's bravo history", () => c.sh.messageRevisions(cid, m3.id), ["forbidden", "not-found"]);
      await check("removed C search no longer surfaces the group", async () => ((await found(c.sh, { q: stamp })).length === 0 ? true : "LEAK after removal"));
      await refused("removed C media-search", () => c.sh.mediaSearch(cid, { q: stamp }), ["forbidden", "not-found"]);
      await refused("removed C roster (sender filter)", () => c.sh.roster(cid), ["forbidden", "not-found"]);
      await check("remaining members still find messages after C's removal", async () => ((await found(b.sh, { q: stamp })).length > 0 ? true : "none"));
    } catch (error) {
      const status = (error as { status?: number }).status;
      say("BLOCKED", `journey aborted — ${detailOf(error)}${status ? ` HTTP ${status}` : ""}`);
    } finally {
      const report = lines.join("\n");
      console.log(report);
      if (process.env.LIVE_REPORT) writeFileSync(process.env.LIVE_REPORT, report + "\n");
      ends.forEach((end) => end());
    }
    expect(lines.filter((line) => line.startsWith("FAIL") || line.startsWith("BLOCKED"))).toEqual([]);
  });
});
