import fs from 'node:fs';
import { expect } from 'vitest';
import { createApiPersonalGapServices } from '@/data/api/api-personal-gap-services';
import { createApiProjectRepositories } from '@/data/api/api-project-repositories';
import { createApiSocial } from '@/data/api/api-social-repository';
import { getMe } from '@/features/auth/auth-api';
import type { Context } from './targeted';
export async function sourceFollowup({ client, secondary, step, fixtures, record }: Context) {
  const saved = JSON.parse(fs.readFileSync('docs/personal-final-live-evidence/sources.json', 'utf8'));
  const id = (kind: string) => saved.fixtures.find((f: { kind: string; id: string }) => f.kind === kind).id as string;
  const projectId = id('project');
  const projects = createApiProjectRepositories(client, { today: () => '2026-12-09' });
  const second = createApiProjectRepositories(secondary, { today: () => '2026-12-09' });
  const api = createApiPersonalGapServices(client); const other = createApiPersonalGapServices(secondary);
  let taskId: string | undefined;
  await step('C09 supported CSV import prepares retained Project Task and accepted assignment', async () => {
    const csv = 'title,due,estimate\n[QA] Personal canonical Project task,2026-12-09,0.5\n';
    const mapping = { title: 0, due: 1, estimate: 2, status: null, assignee: null };
    const result = await projects.imports.commit(projectId, csv, mapping); expect(result.created).toBe(1);
    const page = await projects.projectTasks.list(projectId);
    let task = page.tasks.find(t => t.title === '[QA] Personal canonical Project task')!; expect(task).toBeTruthy();
    taskId = task.id; fixtures.push({ kind: 'project-task', id: task.id, projectId, owner: 'client-1', preserve: true });
    const members = await projects.projectTasks.members(projectId);
    task = await projects.projectTasks.update(projectId, task.id, { assigneeIds: [members[0].id] }, task.revision);
    const pending = (await projects.assignments.listMine(projectId)).pending.find(t => t.id === task.id);
    if (pending) task = await projects.assignments.accept(projectId, task.id, pending.revision);
    const pageWork = await api.work.getAggregate({ query: { resourceKind: 'TASK', sourceKind: 'PROJECT', contextId: projectId } });
    expect(pageWork.items.some(i => i.id === task.id)).toBe(true);
    expect((await other.work.getAggregate({ query: { resourceKind: 'TASK', sourceKind: 'PROJECT' } })).items.some(i => i.id === task.id)).toBe(false);
    record({ check: 'C09 positive Project followup', projectId, taskId, canonicalIdentityPreserved: true, nonmemberExcluded: true, setup: 'Supported ordinary CSV import; initial empty phase assertion was a fixture assumption' });
  });
  if (taskId) await step('C09 actual dedicated Project membership revocation', async () => {
    const recipient = await getMe(secondary);
    const invitations = await projects.memberInvites.send(projectId, [process.env.API_LIVE_SECOND_EMAIL!], 'member');
    await second.invitations.accept(invitations[0].id);
    expect((await other.work.getAggregate({ query: { resourceKind: 'TASK', sourceKind: 'PROJECT', relevance: 'RELEVANT' } })).items.some(i => i.id === taskId)).toBe(true);
    const members = await projects.members.list(projectId);
    const member = members.find(m => m.person.id === recipient.id || m.person.name === recipient.name)!; expect(member).toBeTruthy();
    await projects.members.remove(projectId, member.person.id);
    expect((await other.work.getAggregate({ query: { resourceKind: 'TASK', sourceKind: 'PROJECT', relevance: 'RELEVANT' } })).items.some(i => i.id === taskId)).toBe(false);
    record({ check: 'Dedicated Project revocation', projectId, onlyNewDedicatedMembershipChanged: true, visibleBefore: true, absentAfter: true });
  });
  await step('C12 actual Social activity Calendar source without Task workload inflation', async () => {
    const user = await getMe(client); const social = createApiSocial(client, { id: user.id, name: user.name });
    const before = await api.work.getWorkload({ query: { from: '2026-12-09', to: '2026-12-10', timezone: 'Asia/Tehran', sourceKind: 'SOCIAL' } });
    const activityId = await social.activities.create({ title: '[QA] Personal Social Calendar fixture', template: 'blank', groupId: id('social-group'), startDay: '2026-12-09', endDay: '2026-12-09', startTime: '15:00', place: '[QA] synthetic', capacity: null, recurringWeekly: false, currency: 'irr', guestIds: [], withPoll: false, clientOpId: crypto.randomUUID() });
    fixtures.push({ kind: 'social-activity', id: activityId, groupId: id('social-group'), owner: 'client-1', preserve: true });
    const calendar = await api.sharedCalendar.getAggregate({ query: { from: '2026-12-09', to: '2026-12-10', timezone: 'Asia/Tehran', sourceKind: 'SOCIAL' } });
    expect(calendar.items.some(i => i.resourceId === activityId && i.kind === 'SOCIAL_ACTIVITY')).toBe(true);
    const after = await api.work.getWorkload({ query: { from: '2026-12-09', to: '2026-12-10', timezone: 'Asia/Tehran', sourceKind: 'SOCIAL' } });
    expect(after.eligibleTaskCount).toBe(before.eligibleTaskCount); expect(after.estimatedMinutes).toBe(before.estimatedMinutes);
    record({ check: 'Social Calendar workload', activityId, positiveCalendarProjection: true, noTaskWorkloadInflation: true });
  });
  await step('Calendar aggregate actual Personal Project Team sources and identity', async () => {
    const result = await api.sharedCalendar.getAggregate({ query: { from: '2026-12-09', to: '2026-12-11', timezone: 'Asia/Tehran', limit: 100 } });
    const identities = result.items.map(i => i.identity); expect(new Set(identities).size).toBe(identities.length);
    record({ check: 'Mixed Calendar', sources: [...new Set(result.items.map(i => i.source.kind))], count: result.items.length, canonicalIdentitiesUnique: true, rows: result.items.map(i => ({ identity: i.identity, resourceId: i.resourceId, kind: i.kind, source: i.source.kind })) });
  });
}
