/* What a person has is not rearranged or overwritten by what sync brings in. */
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { openLocalDb } from "../db";
import { taskLinkKind } from "./adapters/record-tasks";
import { createAdapterCtx } from "./ctx";
import { setAside, type Core } from "./records";
import type { RecordRow } from "./types";

const link = (id: string) => ({ id, kind: "url", label: id, url: `https://example.test/${id}` });
let seq = 0;

async function received(own: string[], incoming: string) {
  const db = await openLocalDb(`link-order-${++seq}`);
  await db.table("tasks").put({ id: "t", title: "t", rev: 1, updatedAt: 1, status: "open", links: own.map(link) });
  await taskLinkKind.write(createAdapterCtx(db, Date.now), { target: "t", slot: incoming, base: null }, { kind: "url", label: incoming, url: "https://example.test/x" });
  return ((await db.table("tasks").get("t")) as { links: { id: string }[] }).links.map((l) => l.id);
}

describe("task links received by sync", () => {
  it("go to the end of a list kept in another order", async () => {
    expect(await received(["c", "a"], "b")).toEqual(["c", "a", "b"]);
  });
  it("keep the common order of a list already in it", async () => {
    expect(await received(["a", "c"], "b")).toEqual(["a", "b", "c"]);
  });
});

describe("unsent work set aside when access is removed", () => {
  it("is not overwritten by a second removal", async () => {
    const db = await openLocalDb(`link-order-${++seq}`);
    let at = 0;
    const core = { db, ctx: { now: () => ++at } } as unknown as Core;
    const project = { key: "PROJECT|p", type: "PROJECT", localId: "p", base: null } as RecordRow;
    for (const words of ["first", "second"]) await setAside(core, project, "access-revoked", { words }, null);
    expect((await db.table("syncRecovery").toArray()).map((entry) => (entry as { local: { words: string } }).local.words).sort()).toEqual(["first", "second"]);
  });
});
