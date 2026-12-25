import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import enPersonal from "@/messages/en/personal.json";
import faPersonal from "@/messages/fa/personal.json";
import { decideClick, type AnchorLike, type ClickLike } from "./click";
import { drawerFor, makeState, readMarker, wantsDrawer } from "./drawer";
import { localPathFor, logicalHrefFor, logicalPathFor, resolveLocalHref } from "./path";
import { matchPattern, matchRoute, ROUTE_TABLE } from "./table";

describe("path mapping", () => {
  it("maps logical paths into the /local prefix and back", () => {
    expect(localPathFor("/personal/tasks/x?a=1#h", "prefix")).toBe("/local/personal/tasks/x?a=1#h");
    expect(localPathFor("/projects", "prefix")).toBe("/local/projects");
    expect(logicalPathFor("/local/personal/tasks/x")).toBe("/personal/tasks/x");
    expect(logicalPathFor("/local")).toBe("/");
    expect(logicalHrefFor("/local/personal/tasks?view=board#top")).toBe("/personal/tasks?view=board#top");
  });
  it("is idempotent and leaves foreign paths alone", () => {
    expect(localPathFor("/local/personal/tasks", "prefix")).toBe("/local/personal/tasks");
    expect(localPathFor("/settings", "prefix")).toBe("/settings");
    expect(localPathFor("/personalx/tasks", "prefix")).toBe("/personalx/tasks");
  });
  it("is the identity under takeover", () => {
    expect(localPathFor("/personal/tasks", "takeover")).toBe("/personal/tasks");
    expect(logicalPathFor("/personal/tasks")).toBe("/personal/tasks");
  });
  it("resolves relative and absolute hrefs, refusing other origins", () => {
    const base = "http://localhost:3000/local/personal/tasks?x=1";
    expect(resolveLocalHref("/personal/tasks/abc", base, "prefix")).toMatchObject({ url: "/local/personal/tasks/abc", logical: "/personal/tasks/abc" });
    expect(resolveLocalHref("?view=board", base, "prefix")).toMatchObject({ url: "/local/personal/tasks?view=board", logical: "/personal/tasks" });
    expect(resolveLocalHref("http://evil.test/personal/tasks", base, "prefix")).toBeNull();
    expect(resolveLocalHref("mailto:a@b.c", base, "prefix")).toBeNull();
    expect(resolveLocalHref("/sign-in", base, "prefix")).toBeNull();
    expect(resolveLocalHref("/personal/tasks", "http://localhost:3000/personal/tasks", "takeover")?.url).toBe("/personal/tasks");
  });
});

describe("route table", () => {
  it("matches patterns", () => {
    expect(matchPattern("/personal/tasks/:id", "/personal/tasks/a%20b")).toEqual({ id: "a b" });
    expect(matchPattern("/personal/tasks", "/personal/tasks/x")).toBeNull();
    expect(matchPattern("/personal/goals/*", "/personal/goals")).toEqual({});
    expect(matchPattern("/personal/goals/*", "/personal/goals/a/b")).toEqual({});
  });
  it("serves real screens for tasks and the wired personal pages; create is not an id", () => {
    expect(matchRoute("/personal/tasks")?.row).toMatchObject({ screen: "tasks", implemented: true });
    expect(matchRoute("/personal/tasks/create")?.row.screen).toBe("taskCreate");
    expect(matchRoute("/personal/tasks/42")).toMatchObject({ row: { screen: "taskDetail" }, params: { id: "42" } });
    expect(matchRoute("/")?.row).toMatchObject({ screen: "redirect", to: "/personal/tasks" });
    const real: Record<string, [string, Record<string, string>]> = {
      "/personal": ["overview", {}],
      "/personal/my-day": ["myDay", {}],
      "/personal/inbox": ["inbox", {}],
      "/personal/brain-dump": ["brainDump", {}],
      "/personal/shutdown": ["shutdown", {}],
      "/personal/goals": ["goals", {}],
      "/personal/goals/g%201": ["goals", { id: "g 1" }],
      "/personal/habits/h1": ["habits", { id: "h1" }],
      "/personal/journal": ["journal", {}],
      "/personal/journal/2026-05-01": ["journal", { date: "2026-05-01" }],
      "/personal/notes": ["notes", {}],
      "/personal/notes/n1": ["notes", { id: "n1" }],
      "/personal/finance": ["finance", {}],
      "/personal/focus": ["focus", {}],
      "/personal/insights": ["insights", {}],
      "/personal/review": ["review", {}],
      "/personal/review/1405-07-18": ["review", { week: "1405-07-18" }],
      "/personal/settings": ["settings", {}],
    };
    for (const [path, [screen, params]] of Object.entries(real)) {
      expect(matchRoute(path), path).toMatchObject({ row: { screen, implemented: true }, params });
    }
  });
  it("refuses rows without a local screen yet and unknown personal paths explicitly", () => {
    for (const p of ["/personal/work", "/personal/whatever"]) {
      expect(matchRoute(p)?.row, p).toMatchObject({ screen: "notAvailable", implemented: false });
    }
  });
  it("routes Projects (P16) to the projects screen with id/module/sub params", () => {
    expect(matchRoute("/projects")).toMatchObject({ row: { screen: "projects", implemented: true } });
    expect(matchRoute("/projects/p1/risks/r1")).toMatchObject({ row: { screen: "projects" }, params: { id: "p1", module: "risks", sub: "r1" } });
  });
  it("has no match for foreign paths; every implemented row has a loader and a resolvable title", () => {
    expect(matchRoute("/zzz")).toBeNull();
    const en = enPersonal.pages as Record<string, { title: string }>;
    const fa = faPersonal.pages as Record<string, { title: string }>;
    for (const row of ROUTE_TABLE) {
      expect(row.implemented, row.pattern).toBe(row.screen !== "notAvailable");
      expect(row.implemented || row.screen === "notAvailable", row.pattern).toBe(true);
      if (row.titleKey) {
        expect(en[row.titleKey]?.title, row.pattern).toBeTruthy();
        expect(fa[row.titleKey]?.title, row.pattern).toBeTruthy();
      }
    }
    // Every screen id used by the table has a lazy loader in screens.tsx (source check: the module itself is client-only).
    const loaders = fs.readFileSync(path.resolve(__dirname, "screens.tsx"), "utf8");
    for (const row of ROUTE_TABLE) expect(loaders.includes(`  ${row.screen}: lazy(`), row.screen).toBe(true);
  });
});

describe("drawer state keyed to the document boot id", () => {
  it("opens the drawer only for list -> detail", () => {
    expect(wantsDrawer("/personal/tasks", "/personal/tasks/1")).toBe(true);
    expect(wantsDrawer("/personal/tasks/1", "/personal/tasks/2")).toBe(false);
    expect(wantsDrawer("/personal/tasks", "/personal/tasks/create")).toBe(false);
    expect(wantsDrawer("/personal/work", "/personal/tasks/1")).toBe(false); // background not implemented
  });
  it("ignores a marker written by an earlier document (refresh = page form)", () => {
    const state = makeState("boot-A", { drawer: true, from: "/personal/tasks?view=board" });
    expect(drawerFor(state, "boot-A", "/personal/tasks/1")).toEqual({ drawer: true, from: "/personal/tasks?view=board" });
    expect(drawerFor(state, "boot-B", "/personal/tasks/1")).toEqual({ drawer: false, from: null });
    expect(readMarker(state, "boot-B")).toBeNull();
  });
  it("never shows a drawer off a detail route or without a background", () => {
    expect(drawerFor(makeState("b", { drawer: true, from: "/personal/tasks" }), "b", "/personal/tasks").drawer).toBe(false);
    expect(drawerFor(makeState("b", { drawer: true }), "b", "/personal/tasks/1").drawer).toBe(false);
    expect(drawerFor(null, "b", "/personal/tasks/1").drawer).toBe(false);
  });
});

describe("click interception predicate", () => {
  const ev = (o: Partial<ClickLike> = {}): ClickLike => ({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...o });
  const a = (attrs: Record<string, string>): AnchorLike => ({
    getAttribute: (n) => attrs[n] ?? null,
    hasAttribute: (n) => n in attrs,
  });
  const ctx = { currentUrl: "http://localhost:3000/local/personal/tasks", mode: "prefix" as const };

  it("intercepts plain same-origin local-tree links, mapping /personal to /local/personal", () => {
    expect(decideClick(ev(), a({ href: "/personal/tasks/7" }), ctx)).toMatchObject({ kind: "navigate", target: { url: "/local/personal/tasks/7" } });
    expect(decideClick(ev(), a({ href: "/local/personal/tasks/create" }), ctx).kind).toBe("navigate");
  });
  it("leaves modified clicks, other buttons, targets, downloads, externals and hash jumps to the browser", () => {
    const href = "/personal/tasks/7";
    expect(decideClick(ev({ metaKey: true }), a({ href }), ctx).kind).toBe("native");
    expect(decideClick(ev({ ctrlKey: true }), a({ href }), ctx).kind).toBe("native");
    expect(decideClick(ev({ shiftKey: true }), a({ href }), ctx).kind).toBe("native");
    expect(decideClick(ev({ altKey: true }), a({ href }), ctx).kind).toBe("native");
    expect(decideClick(ev({ button: 1 }), a({ href }), ctx).kind).toBe("native");
    expect(decideClick(ev(), a({ href, target: "_blank" }), ctx).kind).toBe("native");
    expect(decideClick(ev(), a({ href, download: "" }), ctx).kind).toBe("native");
    expect(decideClick(ev(), a({ href, rel: "noopener external" }), ctx).kind).toBe("native");
    expect(decideClick(ev(), a({ href, "data-local-ignore": "" }), ctx).kind).toBe("native");
    expect(decideClick(ev(), a({ href: "https://example.com/personal/tasks" }), ctx).kind).toBe("native");
    expect(decideClick(ev(), a({ href: "#section" }), ctx).kind).toBe("native");
    expect(decideClick(ev(), a({ href: "/personal/tasks#top" }), ctx).kind).toBe("native");
    expect(decideClick(ev(), a({ href: "/notifications" }), ctx).kind).toBe("native"); // an online page
    expect(decideClick(ev(), a({}), ctx).kind).toBe("native");
  });
  it("target=_self still navigates locally", () => {
    expect(decideClick(ev(), a({ href: "/personal/tasks/7", target: "_self" }), ctx).kind).toBe("navigate");
  });
});
