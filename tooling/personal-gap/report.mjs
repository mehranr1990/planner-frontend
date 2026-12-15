import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';

const directory = 'docs/personal-gap-evidence';
const baseline = JSON.parse(fs.readFileSync('docs/personal-live-evidence/coverage.json', 'utf8'));
const delta = JSON.parse(fs.readFileSync(`${directory}/contract-delta.json`, 'utf8'));
const contract = JSON.parse(fs.readFileSync('frontend-handoff/openapi.json', 'utf8'));
const oldContract = JSON.parse(execFileSync('git', ['show', `${baseline.metadata.localFrontendRevision}:frontend-handoff/openapi.json`], { maxBuffer: 40_000_000 }));
const verificationContract = JSON.parse(execFileSync('git', ['-c', 'safe.directory=D:/New folder/planner-backend', '-C', 'D:/New folder/planner-backend', 'show', '0f9ff0a:docs/api/openapi.json'], { maxBuffer: 40_000_000 }));
const files = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(`${dir}/${e.name}`) : [`${dir}/${e.name}`]);
const calls = new Map();
const forms = [];
const literal = n => n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? [n.text] : n && ts.isConditionalExpression(n) ? [...literal(n.whenTrue), ...literal(n.whenFalse)] : [];
const personal = new Set(['auth', 'personal-services', 'finance', 'tasks', 'goals', 'inbox', 'focus', 'habits', 'brain-dump', 'journal', 'review']);
for (const file of files('src').filter(f => /\.tsx?$/.test(f) && !/\.(test|d)\.tsx?$/.test(f))) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const visit = n => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'request') {
      for (const method of literal(n.arguments[0])) for (const path of literal(n.arguments[1])) {
        const key = `${method.toUpperCase()} ${path}`;
        calls.set(key, [...new Set([...(calls.get(key) ?? []), `${file}:${source.getLineAndCharacterOfPosition(n.getStart()).line + 1}`])]);
      }
    }
    if (ts.isJsxElement(n) && n.openingElement.tagName.getText(source) === 'form' && (personal.has(file.split('/')[2]) || /(?:password|recoveryCode|token)/i.test(n.getText(source)))) {
      const method = n.openingElement.attributes.properties.find(a => ts.isJsxAttribute(a) && a.name.getText(source) === 'method');
      forms.push({ file, line: source.getLineAndCharacterOfPosition(n.getStart()).line + 1, method: method?.initializer?.text ?? 'implicit GET', scope: personal.has(file.split('/')[2]) ? 'Personal/auth' : 'shared credential form only' });
    }
    ts.forEachChild(n, visit);
  };
  visit(source);
}
const ui = new Map([
  ['POST /api/v1/notes', ['Quick Note saves a General Note directly; stable retry key; no archived-capture substitute', 'src/features/sheets/quick-note.tsx']],
  ['POST /api/v1/capture/{id}/triage', ['Inbox Task/Note atomically creates the target; immutable server state; no false Undo; duration is a separate acknowledged write', 'src/features/inbox/use-inbox-actions.ts']],
  ['GET /api/v1/search/personal', ['Existing palette: cursor search for Task/Note/Goal/Capture; Journal/Mood excluded; Notes readable as snippets but open awaits U01', 'src/components/shell/command-palette.tsx']],
  ['GET /api/v1/invitation-notifications/unread-count', ['Bell uses authoritative total and refreshes after mark-read', 'src/components/shell/notifications-popover.tsx']],
  ['GET /api/v1/platform/maintenance', ['Personal layout shows localized server messages for Personal module bindings', 'src/features/personal/platform-notice.tsx']],
  ['POST /api/v1/analytics/navigation', ['Personal layout sends approved coarse enum and event ID only; no URL, private ID/query/text or Journal/Mood event', 'src/features/personal/navigation-telemetry.tsx']],
]);
function proposal(o) {
  const p = o.path;
  if (p.startsWith('/api/v1/notes')) return 'U01';
  if (p.includes('/subtasks')) return 'U02';
  if (p.includes('task-templates') || p.includes('saved-task-filters')) return 'U03';
  if (p.includes('/rollover/')) return 'U04';
  if (p.includes('/insights/') || p.includes('/stats') || p.includes('productivity')) return 'U05';
  if (p.includes('/support/')) return 'U06';
  if (p.includes('/moderation/')) return 'U07';
  if (p.includes('/communications/')) return 'U08';
  if (p.includes('/platform/')) return 'U09';
  if (p.includes('/capture/') || p.includes('/files/voice/')) return 'U10';
  if (p.includes('/labels/')) return 'U11';
  if (p.includes('task-occurrences') || p.includes('task-recurrences')) return 'U12';
  if (p.includes('/planning/')) return 'U13';
  if (p.includes('/calendar/') || p.includes('/me/calendar/')) return 'U14';
  if (p.includes('/habits/')) return 'U15';
  if (p.includes('/goals/') || p.includes('/life-areas/')) return 'U16';
  if (p.includes('/focus/') || p.includes('/time-entries')) return 'U17';
  if (p.includes('/journal/') || p.includes('/moods/')) return 'U18';
  if (p.includes('/finance/')) return 'U19';
  if (p.includes('/notifications/test')) return 'U20';
  if (p.includes('/push/')) return 'U21';
  if (p.includes('/me/work/')) return 'U22';
  if (p.includes('/retention')) return 'U23';
  if (p.includes('/revoke-sessions')) return 'U24';
  return null;
}
function review(o, bound, newlyBound) {
  const key = `${o.method} ${o.path}`;
  if (ui.has(key)) return { localClassification: 'LOCAL UI CONNECTED — LIVE RECHECK PENDING', categories: [...(o.adapters.length ? [] : ['missing adapter binding']), 'missing frontend implementation', ...(o.path.includes('/triage') ? ['backend contract limitation'] : [])], decision: o.path.includes('search') ? 'U01' : o.path.includes('/triage') ? 'B03' : null, reason: ui.get(key)[0], uiSource: ui.get(key)[1] };
  if (o.classification === 'INTENTIONALLY UNSUPPORTED') return { localClassification: 'INTENTIONALLY UNSUPPORTED', categories: ['intentional product deferral'], reason: 'Rewards/offline sync stay disabled; no new activation.' };
  if (o.classification.startsWith('NOT TESTED')) return { localClassification: o.classification, categories: ['safety restriction'], reason: o.blocker };
  if ((o.path === '/api/v1/tasks' && o.method === 'POST') || (o.path === '/api/v1/tasks/{id}' && o.method === 'PATCH')) return { localClassification: o.classification, categories: ['backend contract limitation'], decision: 'B04', reason: 'Existing supported-field live evidence retained; energy/context are absent from the contract and explicitly refused before HTTP. Field limitation is not a failure of the verified supported operation.' };
  if ((o.path === '/api/v1/goals' && o.method === 'POST') || (o.path === '/api/v1/goals/{id}' && o.method === 'PATCH')) return { localClassification: o.classification, categories: ['backend contract limitation'], decision: 'B05', reason: 'Supported goal fields retain their evidence. Free-text target semantics are absent; no invented metrics or silent input loss.' };
  if (o.path === '/api/v1/habits/{id}' && o.method === 'PATCH') return { localClassification: o.classification, categories: ['backend contract limitation'], decision: 'B06', reason: 'Supported metadata edits retain evidence; established type/unit changes and one-off rest days remain explicitly unsupported.' };
  if (o.path === '/api/v1/insights/patterns') return { localClassification: o.classification, categories: ['backend runtime defect'], decision: 'B01', reason: 'Five variant failures retained separately; local null-energy correction does not repair runtime 500s.' };
  if (o.path.includes('/me/export')) return { localClassification: o.classification, categories: ['backend runtime defect', ...(!bound ? ['missing adapter binding'] : [])], decision: 'B02', reason: 'Create accepted after repair; asynchronous job FAILED. No READY payload. Archive/attachment download additionally have no approved UI binding.' };
  if (/\/auth\/(verify-email|reset-password\/\{token\})$/.test(o.path)) return { localClassification: 'EXISTING BROWSER-OWNED OPERATION — LINK FIXTURE PENDING', categories: ['existing browser-owned operation', 'missing fixture or prerequisite'], reason: 'Provider-owned email callback/redirect, not a missing JSON adapter; requires an authentic owner-controlled one-time link.' };
  if (o.path.includes('/deletion-request') || o.path.includes('/auth/reset-password')) return { localClassification: o.classification, categories: ['missing fixture or prerequisite'], reason: 'Disposable account/recovery proof required; retained support-fixture owners must not enter erasure. Existing adapters retained.' };
  if (o.path.startsWith('/api/v1/push/')) return { localClassification: o.classification, categories: ['existing browser-owned operation', 'missing fixture or prerequisite', ...(!bound ? ['missing adapter binding'] : [])], decision: 'U21', reason: 'Requires genuine browser subscription, consent, service worker, configured VAPID and delivery worker; no fabricated endpoint. PATCH update has no approved control.' };
  if (o.path.includes('/invitation-notifications/') && o.path.endsWith('/read')) return { localClassification: o.classification, categories: ['missing fixture or prerequisite'], reason: 'Existing mark-read UI/adapter; controlled invitation needed. No new standalone workspace created.' };
  if (o.classification === 'PARTIALLY VERIFIED' && !o.path.includes('send-verification-email')) return { localClassification: 'EXISTING UI — HISTORICAL MIXED EVIDENCE RETAINED', categories: ['missing fixture or prerequisite'], reason: 'Later successful repair/readback evidence retained. Earlier 500 is historical infrastructure evidence, not a current frontend defect; no new blanket live acceptance.' };
  if (o.path.includes('send-verification-email')) return { localClassification: o.classification, categories: ['missing fixture or prerequisite'], reason: 'Denial/validation verified; successful controlled email delivery remains unverified.' };
  if (newlyBound) return { localClassification: 'LOCAL ADAPTER READY — UX DECISION PENDING', categories: ['missing frontend implementation'], decision: proposal(o), reason: 'Typed production binding implemented; no approved screen/action for this separate capability. Exact proposal in UX decisions; no invented workflow or live claim.' };
  if (bound) return { localClassification: o.classification, categories: [], reason: o.blocker || 'Existing adapter/UI and unchanged recorded evidence retained.' };
  return { localClassification: 'MISSING FRONTEND IMPLEMENTATION / BINDING — UX DECISION PENDING', categories: ['missing frontend implementation', 'missing adapter binding'], decision: proposal(o), reason: 'Existing domain screen does not expose this distinct operation. Proposal records the required action, policy and approval; no live success inferred from sibling endpoints.' };
}
const operations = baseline.operations.map(o => {
  const key = `${o.method} ${o.path}`;
  const adapters = calls.get(key) ?? [];
  const newlyBound = !o.adapters.length && adapters.length > 0;
  const contractState = delta.delta.find(d => d.key === key)?.state;
  if (!contract.paths[o.path]?.[o.method.toLowerCase()]) throw new Error(`Missing approved operation ${key}`);
  return { ...o, baselineAdapters: o.adapters, adapters, newlyBound, contractState, ...review(o, adapters.length > 0, newlyBound) };
});
const summarize = (items, select) => Object.fromEntries([...new Set(items.map(select))].map(k => [k, items.filter(x => select(x) === k).length]));
const semanticDiff = (a, b, path = '') => {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) || Array.isArray(b)) return [path];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(k => semanticDiff(a[k], b[k], `${path}/${k}`));
};
const changed = operations.filter(o => o.contractState === 'CHANGED').map(o => ({ key: `${o.method} ${o.path}`, changedSchemaLocations: semanticDiff(oldContract.paths[o.path]?.[o.method.toLowerCase()], contract.paths[o.path][o.method.toLowerCase()]) }));
const verificationChanges = operations.map(o => {
  const before = verificationContract.paths[o.path]?.[o.method.toLowerCase()];
  return { key: `${o.method} ${o.path}`, state: !before ? 'ADDED' : JSON.stringify(before) === JSON.stringify(contract.paths[o.path][o.method.toLowerCase()]) ? 'UNCHANGED' : 'CHANGED', changedSchemaLocations: before ? semanticDiff(before, contract.paths[o.path][o.method.toLowerCase()]) : [] };
});
const metadata = {
  date: '2026-12-03', timezone: 'Asia/Tehran', baselineFile: 'docs/personal-live-evidence/coverage.json',
  backendRevision: execFileSync('git', ['-c', 'safe.directory=D:/New folder/planner-backend', '-C', 'D:/New folder/planner-backend', 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  contractSha256: crypto.createHash('sha256').update(fs.readFileSync('frontend-handoff/openapi.json')).digest('hex'),
  previousGeneratedContractOperations: delta.previousOperations, latestContractOperations: delta.latestOperations,
  applicable: operations.length, addedSinceVerificationBaseline: operations.filter(o => o.addedSinceClientBaseline).length,
  applicableGeneratedContractChanges: summarize(operations, o => o.contractState),
  applicableVerificationBaselineChanges: summarize(verificationChanges, o => o.state),
  baselineLiveClassifications: summarize(operations, o => o.classification), localClassifications: summarize(operations, o => o.localClassification),
  baselineMapped: baseline.metadata.mappedOperations, nowMapped: operations.filter(o => o.adapters.length).length, newlyBound: operations.filter(o => o.newlyBound).length,
  uiOperationsConnectedOrExtended: ui.size, newlyBoundUiOperations: operations.filter(o => o.newlyBound && ui.has(`${o.method} ${o.path}`)).length,
  newlyLiveVerified: 0, deployment: 'NONE',
};
fs.writeFileSync(`${directory}/matrix.json`, JSON.stringify({ metadata, operations }, null, 2));
fs.writeFileSync(`${directory}/personal-contract-changes.json`, JSON.stringify({ metadata: metadata.applicableGeneratedContractChanges, changed, verificationBaseline: '0f9ff0a', verificationChanges: verificationChanges.filter(o => o.state !== 'UNCHANGED'), addedSinceVerificationBaseline: operations.filter(o => o.addedSinceClientBaseline).map(o => ({ key: `${o.method} ${o.path}`, operationId: o.operationId })) }, null, 2));
fs.writeFileSync(`${directory}/native-forms.json`, JSON.stringify({ inspected: forms.length, unsafe: forms.filter(f => f.method !== 'post'), forms }, null, 2));
const rows = operations.map(o => `| ${o.method} ${o.path} | ${o.addedSinceClientBaseline ? 'NEW (26)' : o.contractState} | ${o.classification} | ${o.localClassification} | ${o.categories.join('; ') || 'none'} | ${o.decision ?? '—'} | ${o.adapters.join('<br>') || '—'} | ${o.reason.replaceAll('|', '\\|')} |`);
fs.writeFileSync('docs/personal-gap-matrix.md', `# Personal gap completion operation matrix\n\n2026-12-03, Asia/Tehran. Generated by tooling/personal-gap/report.mjs. ${operations.length} unique operations. Historical live classifications are preserved independently of local implementation. No deployment/new live run.\n\n${metadata.newlyBound} previously unmapped operations now have typed production adapters (${metadata.nowMapped} total). ${metadata.newlyBoundUiOperations} previously unmapped operations reach existing UI, plus the already-bound Notes POST now powers Quick Note: ${ui.size} connected/extended UI operations. Adapter readiness is not workflow acceptance.\n\nDecision IDs refer to [UX proposals](personal-ux-decisions.md) or [Backend handoff](personal-backend-handoff.md). Exact statuses, request IDs, evidence filenames, contract deltas and source locations are retained in [matrix JSON](personal-gap-evidence/matrix.json).\n\n| Operation | Contract | Previous live class | Local class | Gap category | Decision | Current binding | Review result |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n${rows.join('\n')}\n`);
console.log(JSON.stringify(metadata, null, 2));
