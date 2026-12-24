import { describe, expect, it } from "vitest";
import { cacheNameFor, parseVersionReply, resolveWorkerUrl } from "./protocol";

describe("parseVersionReply", () => {
  it("accepts a full VERSION reply", () => {
    expect(parseVersionReply({ type: "VERSION", version: "1.0.0", contentHash: "h", cacheId: "1.0.0-h", expectedEntries: 9 })).toEqual({ version: "1.0.0", contentHash: "h", cacheId: "1.0.0-h", expectedEntries: 9 });
  });
  it("tolerates missing optional fields", () => {
    expect(parseVersionReply({ type: "VERSION", version: "1", cacheId: "1-x" })).toEqual({ version: "1", contentHash: "", cacheId: "1-x", expectedEntries: 0 });
  });
  it("rejects a push-only reply and junk", () => {
    expect(parseVersionReply({ type: "VERSION", version: null, contentHash: null, cacheId: null })).toBeNull();
    expect(parseVersionReply({ type: "OTHER", version: "1", cacheId: "x" })).toBeNull();
    expect(parseVersionReply(null)).toBeNull();
    expect(parseVersionReply("VERSION")).toBeNull();
  });
});

describe("resolveWorkerUrl", () => {
  const origin = "https://planner.test";
  it("reuses the existing registration's URL (one worker with push)", () => {
    expect(resolveWorkerUrl([undefined, "https://planner.test/sw.js?lang=en"], "fa", origin)).toBe("/sw.js?lang=en");
  });
  it("ignores foreign or unrelated scripts and falls back to the document language", () => {
    expect(resolveWorkerUrl(["https://evil.test/sw.js?lang=en", "https://planner.test/other.js"], "en", origin)).toBe("/sw.js?lang=en");
    expect(resolveWorkerUrl([], undefined, origin)).toBe("/sw.js?lang=fa");
    expect(resolveWorkerUrl([null], "de", origin)).toBe("/sw.js?lang=fa");
  });
});

describe("cacheNameFor", () => {
  it("matches the worker's naming", () => {
    expect(cacheNameFor("1.0.0-abc")).toBe("local-1.0.0-abc");
  });
});
