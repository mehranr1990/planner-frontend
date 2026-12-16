import { expect } from 'vitest';
import { createApiPersonalGapServices } from '@/data/api/api-personal-gap-services';
import { createApiProjectRepositories } from '@/data/api/api-project-repositories';
import { createApiTeamRepositories } from '@/data/api/api-team-repositories';
import { createApiCompanyRepository } from '@/data/api/api-company-repository';
import { createApiSocial } from '@/data/api/api-social-repository';
import { getMe } from '@/features/auth/auth-api';
import type { Context } from './targeted';
export async function sourceChecks({ client, secondary, step, fixtures, record }: Context) {
  const api = createApiPersonalGapServices(client);
  const other = createApiPersonalGapServices(secondary);
  const projects = createApiProjectRepositories(client, { today: () => '2026-12-09' });
  const teams = createApiTeamRepositories(client);
  const company = createApiCompanyRepository(client);
  const me = await getMe(client);
  const social = createApiSocial(client, { id: me.id, name: me.name });
  const tag = `[QA] Personal projection ${new Date().toISOString()}`;
  const keep = (kind: string, id: string, extra: object = {}) => { fixtures.push({ kind, id, owner: 'client-1', preserve: true, purpose: 'Personal aggregation only; standalone phase not started', ...extra }); record({ fixtureRecorded: kind, id }); };
  let projectId: string | undefined; let projectTaskId: string | undefined;
  await step('C09 ordinary Project fixture accepted assignment and canonical projection', async () => {
    const project = await projects.projectCreate.create({ name: `${tag} Project`, key: `Q${Date.now().toString(36).slice(-5).toUpperCase()}`, template: 'kanban', startDate: '2026-12-09', endDate: '2026-12-31', attemptId: crypto.randomUUID() });
    projectId = project.id; keep('project', project.id);
    const phases = await projects.milestones.listPhases(project.id); const members = await projects.projectTasks.members(project.id);
    expect(phases.length).toBeGreaterThan(0); expect(members.length).toBeGreaterThan(0);
    const task = await projects.projectTasks.create(project.id, { title: `${tag} Project Task`, phaseId: phases[0].id, assigneeId: members[0].id, due: '2026-12-09', estimateHours: 0.5 }); projectTaskId = task.id; keep('project-task', task.id, { projectId });
    const projected = await api.work.getAggregate({ query: { resourceKind: 'TASK', sourceKind: 'PROJECT', contextId: project.id, limit: 25 } });
    expect(projected.items.some(i => i.id === task.id && i.source.kind === 'PROJECT')).toBe(true);
    expect((await other.work.getAggregate({ query: { resourceKind: 'TASK', sourceKind: 'PROJECT' } })).items.some(i => i.id === task.id)).toBe(false);
    record({ check: 'C09 positive Project', projectId, taskId: task.id, originalIdentity: true, nonmemberExcluded: true, standalonePhaseStarted: false });
  });
  await step('C10 ordinary independent Team Task and Goal fixtures', async () => {
    const team = await teams.teams.create({ name: `${tag} Team`, planningMode: 'weekly' }); keep('team', team.id);
    const members = await teams.teams.members(team.id); const periods = await teams.teamGoals.list(team.id);
    const goal = await teams.teamGoals.create(team.id, { title: `${tag} Team Goal`, periodId: periods.current, dueDay: '2026-12-15' }); keep('team-goal', goal.id, { teamId: team.id });
    const task = await teams.teamTasks.create(team.id, { title: `${tag} Team Task`, assigneeId: members[0].person.id, due: '2026-12-09', estimateHours: 0.5, planned: false }); keep('team-task', task.id, { teamId: team.id });
    const goals = await api.work.getAggregate({ query: { resourceKind: 'GOAL', sourceKind: 'TEAM', contextId: team.id } });
    expect(goals.items.some(i => i.id === goal.id)).toBe(true);
    const tasks = await api.work.getAggregate({ query: { resourceKind: 'TASK', sourceKind: 'TEAM', contextId: team.id } });
    expect(tasks.items.some(i => i.id === task.id)).toBe(true);
    record({ check: 'C10 positive Team', teamId: team.id, goalId: goal.id, taskId: task.id, independentTeam: true, companyOwnedTeam: 'Not exercised; no supported ordinary Client custody producer in the inspected repository' });
  });
  await step('C11 ordinary Company scope Goal fixture and Personal isolation', async () => {
    const made = await company.create({ name: `${tag} Company`, legalName: '', currency: 'rial', fiscalStartMonth: 1, departments: [] }); keep('company', made.id);
    const goal = await company.createGoal(made.id, { level: 'company', title: `${tag} Company Goal`, departmentId: null, parentId: null, krTitle: '[QA] synthetic metric', krTarget: 1 }); keep('company-goal', goal.id, { companyId: made.id });
    const page = await api.work.getAggregate({ query: { resourceKind: 'GOAL', sourceKind: 'COMPANY' } });
    expect(page.items.some(i => i.id === goal.id)).toBe(true);
    expect(page.items.every(i => i.source.kind === 'COMPANY')).toBe(true);
    expect((await other.work.getAggregate({ query: { resourceKind: 'GOAL', sourceKind: 'COMPANY' } })).items.some(i => i.id === goal.id)).toBe(false);
    record({ check: 'C11 positive Company', companyId: made.id, goalId: goal.id, sourceIdentity: true, nonmemberExcluded: true, personalResourcesCopied: false });
  });
  await step('C12 ordinary private Social group explicit Goal opt-in and workload boundary', async () => {
    const groupId = await social.groups.create({ name: `${tag} Social`, description: '[QA] Dedicated Personal projection fixture', publicSummary: '', topic: 'other', currency: 'irr', visibility: 'private', inviteIds: [], clientOpId: crypto.randomUUID() }); keep('social-group', groupId);
    const goalId = await social.challenges.create(groupId, { title: `${tag} Social Goal`, unit: 'check', target: 3, endDay: '2026-12-15' }); keep('social-goal', goalId, { groupId });
    await social.challenges.join(goalId);
    const page = await api.work.getAggregate({ query: { resourceKind: 'GOAL', sourceKind: 'SOCIAL' } }); expect(page.items.some(i => i.id === goalId && i.resourceType === 'SOCIAL_GOAL')).toBe(true);
    expect((await other.work.getAggregate({ query: { resourceKind: 'GOAL', sourceKind: 'SOCIAL' } })).items.some(i => i.id === goalId)).toBe(false);
    const workload = await api.work.getWorkload({ query: { from: '2026-12-09', to: '2026-12-10', timezone: 'Asia/Tehran', sourceKind: 'SOCIAL' } }); expect(workload.eligibleTaskCount).toBe(0); expect(workload.estimatedMinutes).toBe(0);
    record({ check: 'C12 positive Social', groupId, goalId, explicitOptIn: true, privateNonmemberExcluded: true, noSocialTaskInflation: true });
  });
  if (projectId && projectTaskId) await step('C09 dedicated membership grant revocation and aggregate reauthorization', async () => {
    const secondaryUser = await getMe(secondary);
    const invites = await projects.memberInvites.send(projectId!, [process.env.API_LIVE_SECOND_EMAIL!], 'member');
    const second = createApiProjectRepositories(secondary, { today: () => '2026-12-09' });
    await second.invitations.accept(invites[0].id);
    const admitted = await other.work.getAggregate({ query: { resourceKind: 'TASK', sourceKind: 'PROJECT', relevance: 'RELEVANT' } }); expect(admitted.items.some(i => i.id === projectTaskId)).toBe(true);
    const members = await projects.members.list(projectId!);
    const member = members.find(m => m.person.id === secondaryUser.id || m.person.name === secondaryUser.name);
    expect(member).toBeTruthy();
    if (!member) return;
    await projects.members.remove(projectId!, member.person.id);
    const revoked = await other.work.getAggregate({ query: { resourceKind: 'TASK', sourceKind: 'PROJECT', relevance: 'RELEVANT' } }); expect(revoked.items.some(i => i.id === projectTaskId)).toBe(false);
    record({ check: 'Membership revocation', projectId, dedicatedMembershipOnly: true, admittedBefore: true, excludedAfter: true });
  });
}
