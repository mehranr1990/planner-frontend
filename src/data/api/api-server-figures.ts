import { typedAs, type ApiClient } from "@/api/client";
import type { paths as TeamPaths } from "@/api/generated/openapi-p6-teams";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import { newIdempotencyKey } from "@/api/client";
import type { ProjectFigures, ServerFiguresRepository, TeamCapacityDay, TeamFigures, TeamWorkloadMember } from "../personal-services";
import { RepositoryError } from "../repositories";
import { conflictAware } from "./api-project-shared";
import { mapErrors, pageAll, retryOnConflict, revisionTag } from "./api-shared";
import { roster, teamPerson } from "./api-team-repositories";

/*
 * FND-7 · Authoritative workload, capacity and analytics. Every number is the server's; the Client sums
 * nothing it was not given beyond adding the server's own per-day rows of one member. A value the server
 * says is unknown stays null ("Unknown" in the UI), never 0, and a view the caller is not allowed to read
 * is simply absent (null) rather than guessed. Daily Team capacity is read and written through
 * /teams/{id}/capacity (Project daily member capacity is excluded and not touched here).
 */

const PAGE = 100;
const absent = async <T>(call: Promise<T>): Promise<T | null> =>
  call.catch((error: unknown) => {
    if (typeof error === "object" && error && "status" in error && [403, 404].includes((error as { status: number }).status)) return null;
    throw error;
  });

const sumKnown = (values: readonly (number | null)[]): number | null => (values.every((value) => value === null) ? null : values.reduce<number>((total, value) => total + (value ?? 0), 0));

export function createApiServerFigures(client: ApiClient): ServerFiguresRepository {
  const teams = typedAs<TeamPaths>(client);
  return {
    team: (teamId, range) =>
      mapErrors(async (): Promise<TeamFigures> => {
        const timezone = getPlannerTimeZone();
        const window = { fromDate: range.from, toDate: range.to, timezone };
        const span = { from: range.from, to: range.to, timezone };
        const people = await roster(teams, teamId).then((rows) => new Map(rows.map((row) => [row.id, teamPerson(row)])), () => new Map());
        const nameOf = (accessId: string) => people.get(accessId)?.name ?? "";
        const [workload, portfolio, availability, forecast, cross, readiness, capacity] = await Promise.all([
          absent(client.request("get", "/api/v1/teams/{id}/workload", { path: { id: teamId }, query: window }).then((r) => r.data)),
          absent(client.request("get", "/api/v1/teams/{id}/portfolio", { path: { id: teamId }, query: window }).then((r) => r.data)),
          absent(client.request("get", "/api/v1/teams/{id}/availability", { path: { id: teamId }, query: span }).then((r) => r.data)),
          absent(client.request("get", "/api/v1/teams/{id}/forecast", { path: { id: teamId }, query: span }).then((r) => r.data)),
          absent(client.request("get", "/api/v1/teams/{id}/cross-team-workload", { path: { id: teamId }, query: span }).then((r) => r.data)),
          absent(client.request("get", "/api/v1/teams/{id}/task-readiness", { path: { id: teamId } }).then((r) => r.data)),
          absent(pageAll(async (after) => (await client.request("get", "/api/v1/teams/{id}/capacity", { path: { id: teamId }, query: { ...window, limit: PAGE, after } })).data)),
        ]);

        const members = new Map<string, TeamWorkloadMember>();
        for (const row of workload?.rows ?? []) {
          const id = row.member.accessId;
          const current = members.get(id) ?? { accessId: id, name: nameOf(id), capacityMinutes: null, allocatedMinutes: 0, overbookedMinutes: null, estimatedMinutes: 0, unknownEstimates: 0, unknownCapacityDays: 0 };
          current.capacityMinutes = sumKnown([current.capacityMinutes, row.capacityMinutes]);
          current.overbookedMinutes = sumKnown([current.overbookedMinutes, row.overbookedMinutes]);
          current.allocatedMinutes += row.allocatedMinutes;
          current.estimatedMinutes += row.estimatedMinutes;
          current.unknownEstimates += row.unknownEstimates;
          if (row.capacityMinutes === null) current.unknownCapacityDays += 1;
          members.set(id, current);
        }

        const generations = new Map<string, number>();
        for (const row of workload?.rows ?? []) generations.set(row.member.accessId, row.member.generation);
        for (const row of capacity ?? []) generations.set(row.member.accessId, row.member.generation);
        const memberList = () => [...generations.entries()].map(([accessId, generation]) => ({ accessId, generation, name: nameOf(accessId) })).sort((a, b) => a.name.localeCompare(b.name));

        return {
          window: { from: range.from, to: range.to },
          workload: workload ? [...members.values()].sort((a, b) => a.name.localeCompare(b.name)) : null,
          portfolio: portfolio
            ? {
                taskCount: portfolio.summary.taskCount,
                statusCounts: portfolio.summary.statusCounts,
                estimatedMinutes: portfolio.summary.estimatedMinutes,
                unknownEstimates: portfolio.summary.unknownEstimates,
                overdueTaskCount: portfolio.summary.overdueTaskCount,
                completedInWindow: portfolio.summary.completedInWindow,
              }
            : null,
          availability: availability
            ? { ...availability.capacity.totals, missingEstimates: availability.missingEstimates, hiddenProjectWork: availability.hiddenProjectWork }
            : null,
          forecast: forecast ? { advisory: forecast.advisory, periods: forecast.periods.length, overallocatedMinutes: forecast.periods.reduce((total, period) => total + (period.overallocatedMinutes ?? 0), 0), unknownEstimates: forecast.periods.reduce((total, period) => total + period.unknownEstimates, 0) } : null,
          crossTeam: cross ? { distinctTasks: cross.distinctTasks, knownEstimatedMinutes: cross.knownEstimatedMinutes, unknownEstimates: cross.unknownEstimates, capacityMinutes: cross.capacityMinutes, recordedMinutes: cross.recordedMinutes } : null,
          readiness: readiness ? { ready: readiness.items.filter((item) => item.ready).length, blocked: readiness.items.filter((item) => !item.ready && item.status !== "DONE" && item.status !== "CANCELED").length } : null,
          capacity: capacity
            ? capacity.map((row): TeamCapacityDay => ({ id: row.id, accessId: row.member.accessId, generation: row.member.generation, memberName: nameOf(row.member.accessId), date: row.date, availableMinutes: row.availableMinutes, revision: row.revision })).sort((a, b) => a.date.localeCompare(b.date) || a.memberName.localeCompare(b.memberName))
            : null,
          members: memberList(),
        };
      }),

    // One day of one member (null minutes = "unknown", 0 = not working). Update when a row exists for that day, else create.
    setCapacity: (teamId, input) =>
      mapErrors(async () => {
        if (input.availableMinutes !== null && (!Number.isInteger(input.availableMinutes) || input.availableMinutes < 0 || input.availableMinutes > 1440)) throw new RepositoryError("invalid", "Minutes are 0–1440");
        const timezone = getPlannerTimeZone();
        const read = async () => (await pageAll(async (after) => (await client.request("get", "/api/v1/teams/{id}/capacity", { path: { id: teamId }, query: { fromDate: input.date, toDate: input.date, timezone, limit: PAGE, after } })).data)).find((row) => row.member.accessId === input.accessId && row.date === input.date);
        const member = { accessId: input.accessId, generation: input.generation };
        let existing = await read();
        if (!existing) {
          await client.request("post", "/api/v1/teams/{id}/capacity", { path: { id: teamId }, header: { "Idempotency-Key": newIdempotencyKey() }, body: { id: crypto.randomUUID(), member, date: input.date, timezone, availableMinutes: input.availableMinutes } });
          return;
        }
        const send = () => client.request("patch", "/api/v1/teams/{id}/capacity/{capacityId}", { path: { id: teamId, capacityId: existing!.id }, header: { "If-Match": revisionTag(existing!.revision) }, body: { member, date: input.date, timezone, availableMinutes: input.availableMinutes } });
        await conflictAware(() => retryOnConflict(send, async () => (existing = await read())));
      }),

    project: (projectId, range) =>
      mapErrors(async (): Promise<ProjectFigures> => {
        const query = { fromAt: range.fromAt, toAt: range.toAt };
        const [report, analytics] = await Promise.all([
          absent(client.request("get", "/api/v1/projects/{projectId}/reports/current", { path: { projectId }, query }).then((r) => r.data)),
          absent(client.request("get", "/api/v1/projects/{projectId}/analytics", { path: { projectId }, query }).then((r) => r.data)),
        ]);
        return {
          asOf: analytics?.asOf ?? report?.asOf ?? null,
          report: report
            ? { taskCount: report.taskCount, statusCounts: report.statusCounts, completedInWindow: report.completedInWindow, overdueTaskCount: report.overdueTaskCount, estimatedMinutes: report.estimatedMinutes, unknownEstimates: report.unknownEstimates, recordedSeconds: report.recordedSeconds, openRiskCount: report.openRiskCount, openIssueCount: report.openIssueCount }
            : null,
          analytics: analytics
            ? {
                completedTasks: analytics.completedTasks,
                overdueTasks: analytics.overdueTasks,
                onTimePercent: analytics.onTime.percent,
                completedWithDueDate: analytics.onTime.completedWithDueDate,
                completedOnTime: analytics.onTime.completedOnTime,
                cycleMedianSeconds: analytics.cycleTime.medianSeconds,
                knownCycleTasks: analytics.cycleTime.knownCompletedTasks,
                unknownCycleTasks: analytics.cycleTime.unknownCompletedTasks,
                weeklyThroughput: analytics.weeklyThroughput.map((week) => ({ fromAt: week.fromAt, completedTasks: week.completedTasks })),
                assigneeCount: analytics.assignees.length,
                assignees: analytics.assignees.map((row) => ({ accessId: row.accessId, taskCount: row.taskCount, completedTasks: row.completedTasks, overdueTasks: row.overdueTasks })),
              }
            : null,
        };
      }),
  };
}
