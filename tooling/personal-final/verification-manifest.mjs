import fs from 'node:fs';
const inventory=JSON.parse(fs.readFileSync('docs/personal-final-evidence/inventory.json','utf8'));
const groups=[
 ['src/features/notes/notes-screen.test.tsx','rendered UI + production transport',['GET notes','GET notes/{id}','PATCH notes/{id}','DELETE notes/{id}','GET notes/folders']],
 ['src/data/api/api-personal-gap-services.test.ts','production adapter',['POST notes','PATCH notes/folders/{id}','GET search/personal','GET platform/maintenance','POST analytics/navigation']],
 ['src/data/api/api-tasks-repository.test.ts','production adapter',['GET tasks','POST tasks','GET tasks/{id}','PATCH tasks/{id}']],
 ['src/data/api/api-goals-repository.test.ts','production adapter',['GET goals','POST goals','GET goals/{id}','PATCH goals/{id}']],
 ['src/data/api/api-inbox-repository.test.ts','production adapter',['GET capture','POST capture','GET capture/{id}','PATCH capture/{id}','POST capture/{id}/triage']],
 ['src/features/personal-runtime/workflows.test.tsx','rendered UI + production transport',['GET support/queues','GET support/tickets','POST support/tickets','POST moderation/reports','GET communications/inbox','POST communications/inbox/{id}/read','GET communications/preferences','PATCH communications/preferences','POST planning/rollover/preview','POST planning/rollover/commit','GET focus/sessions','GET focus/sessions/{id}','GET focus/sessions/{id}/history','POST focus/sessions/{id}/recovery','POST focus/sessions/{id}/pause']],
 ['src/features/personal-runtime/record-workflows.test.tsx','rendered UI + production transport',['GET habits/{id}','GET habits/{id}/stats','GET habits/{id}/schedules','GET habits/{id}/entries','GET habits/{id}/entries/{entryId}','GET habits/{id}/entries/{entryId}/history','PATCH habits/{id}/entries/{entryId}','GET journal/entries','GET moods','GET journal/entries/{id}','GET journal/entries/{id}/history','PATCH journal/entries/{id}','POST calendar/events']],
 ['src/data/api/api-habits-repository.test.ts','production adapter',['POST habits/{id}/entries']],
 ['src/features/personal-runtime/record-workflows.test.tsx','rendered UI + production transport',['GET calendar/time-blocks','GET calendar/time-blocks/{id}','PATCH calendar/time-blocks/{id}']],
 ['src/features/tasks/use-confirm-task-completion.test.tsx','rendered UI + production transport',['GET tasks/{id}/subtasks']],
 ['src/data/api/api-blocks-repository.test.ts','production adapter',['GET calendar/views']],
 ['src/features/finance/finance-management.test.tsx','rendered UI + production transport',['POST finance/transfers','POST finance/transactions/from-capture']],
 ['src/data/api/api-insights-repository.test.ts','production adapter',['GET insights/patterns']],
];
const rows=groups.flatMap(([file,level,ops])=>ops.map(op=>{const [method,suffix]=op.split(' ');const path=`/api/v1/${suffix}`;if(!inventory.operations.some(o=>o.method===method&&o.path===path))throw new Error(`Not tracked: ${method} ${path}`);if(/me\/exports?/.test(path))throw new Error('B02 excluded');return {method,path,level,test:file};}));
const unique=new Map(rows.map(r=>[`${r.method} ${r.path}`,r]));
fs.writeFileSync('docs/personal-final-evidence/verification-manifest.json',JSON.stringify({basis:'Conservative distinct-operation subset with targeted production-adapter or rendered-workflow regression evidence. Incidental calls, successful compilation, mocks alone and untested bindings are not promoted to operation acceptance. Count only after the referenced tests pass.',operations: [...unique.values()]},null,2)+'\n');
console.log(`Targeted locally verified operation subset: ${unique.size}`);
