import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockRepositories } from "@/data/mock";
import { openLocalDb, type LocalDb } from "../db";
import { createLocalRepositories, LocalUnavailableError, unavailableRepository } from "./index";
import { CAPTURE_SLOTS } from "./capture";
import { FINANCE_SLOTS } from "./finance";
import { HABITS_SLOTS } from "./habits";
import { NOTES_SLOTS } from "./notes";
import { INSIGHTS_SLOTS } from "./insights";
import { SETTINGS_SLOTS } from "./settings";
import { PLAN_SLOTS } from "./plan";
import { PROJECT_SLOTS } from "./projects";
import { FILE_SLOTS } from "./files-slots";

// Slots a P14/P15 lane implemented: they are real now, exercised by their own lane tests. Everything else still refuses.
const IMPLEMENTED = new Set<string>(["tasks", ...PLAN_SLOTS, ...CAPTURE_SLOTS, ...FINANCE_SLOTS, ...HABITS_SLOTS, ...NOTES_SLOTS, ...INSIGHTS_SLOTS, ...SETTINGS_SLOTS, ...PROJECT_SLOTS, ...FILE_SLOTS]);

let db: LocalDb;
beforeEach(async () => {
  db = await openLocalDb("acct-refusals");
});

describe("createLocalRepositories", () => {
  it("every Repositories slot is a lane implementation or refuses (keys derived from the mock)", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network"));
    const repos = createLocalRepositories(db) as unknown as Record<string, Record<string, unknown>>;
    const mock = createMockRepositories() as unknown as Record<string, unknown>;
    const keys = Object.keys(mock);
    expect(keys.length).toBeGreaterThan(50);
    for (const key of keys) {
      expect(key in repos, `slot ${key} is missing`).toBe(true);
      if (IMPLEMENTED.has(key)) continue;
      const slot = repos[key];
      const mockSlot = mock[key];
      // The optional, function-valued / object hooks are simply absent, never faked.
      if (typeof mockSlot !== "object" || mockSlot === null) continue;
      const method = Object.keys(mockSlot)[0];
      if (!method) continue;
      const result = (slot![method] as (...args: unknown[]) => Promise<unknown>)("any", "args");
      await expect(result, `${key}.${method}`).rejects.toBeInstanceOf(LocalUnavailableError);
      await expect(result).rejects.toMatchObject({ feature: key });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("tasks is real, and the optional slots are not provided", async () => {
    const repos = createLocalRepositories(db);
    await expect(repos.tasks.list()).resolves.toEqual([]);
    expect(repos.invalidatePlanning).toBeUndefined();
    expect(repos.personalGap).toBeUndefined();
  });

  it("never returns mock fixtures: a refused read does not resolve", async () => {
    const repos = createLocalRepositories(db) as unknown as Record<string, Record<string, () => Promise<unknown>>>;
    for (const [slot, method] of [["invitations", "listMine"], ["teams", "list"], ["teamWork", "list"]] as const) {
      await expect(repos[slot]![method]!()).rejects.toBeInstanceOf(LocalUnavailableError);
    }
  });
});

describe("unavailableRepository", () => {
  it("returns rejected promises with a UI-safe message and is not thenable", async () => {
    const stub = unavailableRepository<{ read(): Promise<string> }>("journal");
    const error = await stub.read().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LocalUnavailableError);
    expect((error as LocalUnavailableError).feature).toBe("journal");
    expect((error as Error).message).toContain("journal");
    // awaiting the stub itself must not hang or call a fake `then`
    expect(await Promise.resolve(stub)).toBe(stub);
  });
});
