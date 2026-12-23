import { describe, expect, it, vi } from "vitest";
import { ApiHttpError } from "@/api/errors";
import type { SharedContext } from "./context";
import { createApiSh1 } from "./sh1";

const ID = "11111111-1111-4111-8111-111111111111";

function harness(reply: (path: string) => unknown) {
  const request = vi.fn(async (method: string, path: string, init: Record<string, unknown> = {}) => {
    void method;
    void init;
    const value = reply(path);
    if (value instanceof Error) throw value;
    return { data: value };
  });
  const context = { client: { request }, api: { request }, me: { id: "u", name: "U", initials: "U" } } as unknown as SharedContext;
  return { repo: createApiSh1(context), request };
}

describe("SH-1 adapter request shapes", () => {
  it("recovery: GET /conversations/{id}/recovery with cursor (when given) and limit; no body, no headers", async () => {
    const { repo, request } = harness(() => ({ items: [], nextCursor: null, hasMore: false, throughSequence: "0", changeCursor: "cc" }));
    await repo.recovery(ID);
    await repo.recovery(ID, "next");
    expect(request).toHaveBeenNthCalledWith(1, "get", "/api/v1/conversations/{id}/recovery", { path: { id: ID }, query: { limit: 100 } });
    expect(request).toHaveBeenNthCalledWith(2, "get", "/api/v1/conversations/{id}/recovery", { path: { id: ID }, query: { cursor: "next", limit: 100 } });
  });

  it("media-timeline and media-changes use their own paths and the cursor", async () => {
    const { repo, request } = harness(() => ({ items: [], nextCursor: "n", hasMore: false, changeCursor: "cc" }));
    await repo.mediaTimeline(ID, "t");
    await repo.mediaChanges(ID, "ch");
    expect(request).toHaveBeenNthCalledWith(1, "get", "/api/v1/conversations/{id}/media-timeline", { path: { id: ID }, query: { cursor: "t", limit: 100 } });
    expect(request).toHaveBeenNthCalledWith(2, "get", "/api/v1/conversations/{id}/media-changes", { path: { id: ID }, query: { cursor: "ch", limit: 100 } });
  });

  it("the engine source keeps HTTP errors unmapped (status and Retry-After reach the engine)", async () => {
    const { repo } = harness(() => new ApiHttpError(429, undefined, undefined, "7"));
    await expect(repo.source(ID).changes("c")).rejects.toMatchObject({ status: 429, retryAfter: 7 });
    await expect(repo.source(ID).recover(undefined)).rejects.toMatchObject({ status: 429 });
  });

  it("without the page mapper (Mock-like context) mapping yields nothing instead of inventing messages", async () => {
    const { repo } = harness(() => ({}));
    expect(await repo.mapMessages(ID, [])).toEqual([]);
    expect(repo.sequenceOf("x")).toBeUndefined();
  });
});
