import { describe, expect, it } from "vitest";
import { ApiHttpError } from "@/api/errors";
import { createApiProjectWorkInsights } from "./api-project-work-insights";
import { err, fakeApi, json } from "./test-support";

/* SEC-7: the task export is the server's (export.visible + record / byte limits); nothing is assembled in the browser. */

const P = "p1";
const exportsApi = (answer: () => Response) =>
  fakeApi((call, parts) => (call.method === "POST" && parts.join("/") === `projects/${P}/exports` ? answer() : err(404)));

describe("SEC-7 project server export", () => {
  it("requests CSV or JSON from POST /projects/{id}/exports and returns the served bytes", async () => {
    const csv = exportsApi(() => new Response("id,title\n1,A", { status: 200, headers: { "Content-Type": "text/csv" } }));
    const blob = await createApiProjectWorkInsights(csv.client, { today: () => "2026-12-16" }).reports.exportTasks(P, "csv");
    expect(csv.calls.at(-1)).toMatchObject({ method: "POST", path: `/projects/${P}/exports`, body: { format: "CSV" } });
    expect(await blob.text()).toBe("id,title\n1,A");
    const jsonApi = exportsApi(() => json({ schemaVersion: 1, projectId: P, generatedAt: "2026-12-16T00:00:00.000Z", tasks: [] }));
    const data = await createApiProjectWorkInsights(jsonApi.client, { today: () => "2026-12-16" }).reports.exportTasks(P, "json");
    expect(jsonApi.calls.at(-1)!.body).toEqual({ format: "JSON" });
    expect(JSON.parse(await data.text())).toMatchObject({ schemaVersion: 1, projectId: P });
  });

  it("over the project's export limit (413) the error reaches the screen unchanged; without export.visible it is forbidden", async () => {
    const tooLarge = exportsApi(() => err(413));
    await expect(createApiProjectWorkInsights(tooLarge.client, { today: () => "2026-12-16" }).reports.exportTasks(P, "csv")).rejects.toSatisfy((error) => error instanceof ApiHttpError && error.status === 413);
    const denied = exportsApi(() => err(403));
    await expect(createApiProjectWorkInsights(denied.client, { today: () => "2026-12-16" }).reports.exportTasks(P, "csv")).rejects.toMatchObject({ code: "forbidden" });
  });
});
