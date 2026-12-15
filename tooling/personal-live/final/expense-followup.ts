import fs from 'node:fs';
import { expect } from 'vitest';
import { createApiPersonalGapServices } from '@/data/api/api-personal-gap-services';
import { instantAtTime } from '@/lib/dates/clock-time';
import type { Context } from './targeted';
export async function expenseFollowup({ client, step, fixtures, record }: Context) {
  const api = createApiPersonalGapServices(client);
  const saved = JSON.parse(fs.readFileSync('docs/personal-final-live-evidence/completion.json', 'utf8'));
  const functional = JSON.parse(fs.readFileSync('docs/personal-final-live-evidence/functional.json', 'utf8'));
  await step('Finance retained fixtures with explicit account-zone historical instant', async () => {
    const categoryId = saved.fixtures.find((f: {kind: string}) => f.kind === 'finance-category').id;
    const accountId = functional.fixtures.find((f: {kind: string}) => f.kind === 'finance-account').id;
    const captureId = saved.fixtures.find((f: {kind: string}) => f.kind === 'capture').id;
    const capture = await api.captures.getById({path:{id:captureId}}); expect(capture.state).toBe('INBOX');
    const result = await api.finance.createTransactionsFromCapture({header:{'Idempotency-Key':crypto.randomUUID()},body:{captureId,captureRevision:capture.revision,expense:{type:'EXPENSE',accountId,amount:'1000',categoryId,localDate:'2026-12-09',occurredAt:new Date(instantAtTime('2026-12-09','00:00')).toISOString(),timezone:'Asia/Tehran'}}});
    fixtures.push({kind:'finance-transaction',id:result.transaction.id,owner:'client-1',preserve:true,captureId});
    expect((await api.captures.getById({path:{id:captureId}})).state).toBe('TRIAGED');
    expect((await api.finance.getTransactionsById({path:{id:result.transaction.id}})).localDate).toBe('2026-12-09');
    for (const f of saved.fixtures.filter((f: {kind: string}) => ['finance-category','budget','savings-goal'].includes(f.kind))) {
      if(f.kind==='finance-category') await api.finance.getCategoriesById({path:{id:f.id}});
      if(f.kind==='budget') expect(Number((await api.finance.getBudgetsById({path:{id:f.id}})).limit)).toBe(11000);
      if(f.kind==='savings-goal') {expect(Number((await api.finance.getSavingsGoalsById({path:{id:f.id}})).manualAmount)).toBe(75);await api.finance.getSavingsGoalsByIdHistory({path:{id:f.id}});}
    }
    record({check:'Finance date correction',original400:'Dec 9 localDate with omitted occurredAt defaulted to Dec 12; contract correctly rejected inconsistent day',explicitHistoricalInstant:true,atomicCaptureTriaged:true,persistence:true});
  });
}
