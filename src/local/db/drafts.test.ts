import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { clearDraft, listDrafts, loadDraft, moveDraft, openLocalDb, saveDraft } from "./index";

let n = 0;
const open = () => openLocalDb(`acct-drafts-${++n}`);

describe("listDrafts / moveDraft", () => {
  it("lists only the prefix, newest first", async () => {
    const db = await open();
    await saveDraft(db, "route:task-create:a", { title: "old" });
    await new Promise((r) => setTimeout(r, 5));
    await saveDraft(db, "route:task-create:b", { title: "new" });
    await saveDraft(db, "route:other:x", { title: "unrelated" });
    const rows = await listDrafts<{ title: string }>(db, "route:task-create");
    expect(rows.map((r) => r.value.title)).toEqual(["new", "old"]);
  });

  it("moves a draft in one step: the source is gone, the target has the exact value, a missing source changes nothing", async () => {
    const db = await open();
    await saveDraft(db, "k:from", { title: "keep", n: 1 });
    expect(await moveDraft(db, "k:from", "k:to")).toBe(true);
    expect(await loadDraft(db, "k:from")).toBeUndefined();
    expect(await loadDraft(db, "k:to")).toEqual({ title: "keep", n: 1 });
    expect(await moveDraft(db, "k:nothing", "k:to2")).toBe(false);
    expect(await loadDraft(db, "k:to2")).toBeUndefined();
    await clearDraft(db, "k:to");
  });
});
