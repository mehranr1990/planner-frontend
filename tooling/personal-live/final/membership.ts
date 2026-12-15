import fs from 'node:fs';
import { expect } from 'vitest';
import { createApiPersonalGapServices } from '@/data/api/api-personal-gap-services';
import { createApiProjectRepositories } from '@/data/api/api-project-repositories';
import type { Context } from './targeted';
export async function membershipChecks({ client, secondary, step, record }: Context) {
  const saved = JSON.parse(fs.readFileSync('docs/personal-final-live-evidence/source-followup.json', 'utf8'));
  const fixture = saved.fixtures.find((f: { kind: string }) => f.kind === 'project-task');
  const { projectId, id: taskId } = fixture as { projectId: string; id: string };
  const projects = createApiProjectRepositories(client, { today: () => '2026-12-09' });
  const recipient = createApiProjectRepositories(secondary, { today: () => '2026-12-09' });
  const api = createApiPersonalGapServices(secondary);
  await step('Dedicated accepted assignment then membership revocation', async () => {
    const members = await projects.members.list(projectId);
    const candidates = members.filter(m => m.role === 'member'); expect(candidates).toHaveLength(1);
    const member = candidates[0]; const owner = members.find(m => m.role === 'owner')!;
    const task = await projects.projectTasks.get(projectId, taskId);
    await projects.projectTasks.update(projectId, taskId, { assigneeIds: [owner.person.id, member.person.id] }, task.revision);
    const pending = (await recipient.assignments.listMine(projectId)).pending.find(t => t.id === taskId);
    if (pending) await recipient.assignments.accept(projectId, taskId, pending.revision);
    const before = await api.work.getAggregate({ query: { resourceKind: 'TASK', sourceKind: 'PROJECT' } });
    expect(before.items.some(i => i.id === taskId)).toBe(true);
    await projects.members.remove(projectId, member.person.id);
    const after = await api.work.getAggregate({ query: { resourceKind: 'TASK', sourceKind: 'PROJECT' } });
    expect(after.items.some(i => i.id === taskId)).toBe(false);
    record({ check: 'Membership revocation followup', harnessCorrection: 'Membership admission alone does not satisfy accepted Task assignment relevance', projectId, taskId, dedicatedMembershipOnly: true, acceptedAssignmentVisibleBefore: true, absentAfterRevocation: true });
  });
}

export async function revocationChecks({ client, secondary, step, record }: Context) {
  const saved = JSON.parse(fs.readFileSync('docs/personal-final-live-evidence/source-followup.json', 'utf8'));
  const { projectId } = saved.fixtures.find((f: { kind: string }) => f.kind === 'project-task') as { projectId: string };
  const projects = createApiProjectRepositories(client, { today: () => '2026-12-09' });
  const api = createApiPersonalGapServices(secondary);
  await step('Dedicated Project membership revocation removes actual pending assignment projection', async () => {
    const before = await api.work.getAggregate({ query: { resourceKind: 'ASSIGNMENT', sourceKind: 'PROJECT' } });
    expect(before.items.some(i => i.source.contextId === projectId)).toBe(true);
    const members = await projects.members.list(projectId);
    const candidates = members.filter(m => m.role === 'member'); expect(candidates).toHaveLength(1);
    await projects.members.remove(projectId, candidates[0].person.id);
    const after = await api.work.getAggregate({ query: { resourceKind: 'ASSIGNMENT', sourceKind: 'PROJECT' } });
    expect(after.items.some(i => i.source.contextId === projectId)).toBe(false);
    record({ check: 'Actual membership revocation', projectId, resourceKind: 'ASSIGNMENT', realProjectionVisibleBefore: true, absentAfterRevocation: true, dedicatedMembershipOnly: true, managementAssignmentListBypassed: false });
  });
}
