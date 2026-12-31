import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { refreshesOnLocalWrite } from "./local-providers";

describe("a committed local write refreshes cached queries except the rollover preview snapshot", () => {
  it("keeps the confirmed rollover preview (its task revisions) while every other active query refetches", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000 } } });
    const preview = vi.fn(async () => ({ items: [{ taskId: "t", taskRevision: 1 }] }));
    const tasks = vi.fn(async () => []);
    const stops = [
      new QueryObserver(client, { queryKey: ["rollover-preview", "2026-10-13", "2026-10-14"], queryFn: preview }).subscribe(() => {}),
      new QueryObserver(client, { queryKey: ["tasks", "today"], queryFn: tasks }).subscribe(() => {}),
    ];
    await vi.waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(tasks).toHaveBeenCalledTimes(1));
    await client.invalidateQueries({ predicate: (query) => refreshesOnLocalWrite(query.queryKey) });
    expect(tasks).toHaveBeenCalledTimes(2);
    expect(preview).toHaveBeenCalledTimes(1);
    expect(refreshesOnLocalWrite(["rollover-preview", "a", "b"])).toBe(false);
    expect(refreshesOnLocalWrite(["tasks"])).toBe(true);
    // Who is signed in is not a local record: asking again after every write only loads the server.
    expect(refreshesOnLocalWrite(["auth", "session"])).toBe(false);
    stops.forEach((stop) => stop());
  });
});
