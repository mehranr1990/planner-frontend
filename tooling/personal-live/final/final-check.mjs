import fs from 'node:fs';
import assert from 'node:assert/strict';
const directory = 'docs/personal-final-live-evidence';
const unitPath = `${directory}/unit-reconciled.json`;
const full = JSON.parse(fs.readFileSync('test-results/personal-final-live/gates/unit.json', 'utf8'));
const files = new Map(full.testResults.map(f => [f.name, f]));
const names = [];
for (const name of ['finance-recheck', 'insights-recheck', 'ledger-date-recheck-2']) {
  const result = JSON.parse(fs.readFileSync(`test-results/personal-final-live/${name}.json`, 'utf8'));
  for (const file of result.testResults) {files.set(file.name,file);names.push(file.name);}
}
const tests = [...files.values()].flatMap(f => f.assertionResults);
const reconciled = {passed:tests.filter(t=>t.status==='passed').length,failed:tests.filter(t=>t.status==='failed').length,skipped:tests.filter(t=>['pending','skipped','todo','disabled'].includes(t.status)).length,files:files.size,wholeFileFollowup:[...new Set(names)],method:'Full checkpoint with latest whole-file Finance/Insights/ledger-date/message/transport follow-ups replacing overlaps'};
assert.equal(reconciled.failed,0);
fs.writeFileSync(unitPath,JSON.stringify(reconciled,null,2));
const inventory = JSON.parse(fs.readFileSync(`${directory}/operation-inventory.json`,'utf8'));
assert.equal(inventory.operations.length,371);
assert.equal(new Set(inventory.operations.map(o=>o.operation)).size,371);
assert.equal(Object.values(inventory.meta.counts).reduce((a,b)=>a+b,0),371);
assert.equal(inventory.meta.newSchemaFailures,0);
const preservation = JSON.parse(fs.readFileSync(`${directory}/preservation.json`,'utf8'));
assert.equal(preservation.retained.filter(f=>f.matches).length,28);
assert.equal(preservation.historical.filter(f=>f.matches).length,51);
assert.equal(preservation.backendComposeUnchanged,true);
for (const name of ['sessions','expense-followup']) {
  const run = JSON.parse(fs.readFileSync(`${directory}/${name}.json`,'utf8'));
  assert.ok(run.steps.every(s=>s.result==='PASS'));
  assert.equal(run.identities.filter(i=>i.loggedOut===true).length,2);
}
console.log(JSON.stringify({reconciled,operations:371,preservation:'28/28 and 51/51; Backend compose unchanged',sessionsAndExpenseFollowup:'Passed and logged out'},null,2));
