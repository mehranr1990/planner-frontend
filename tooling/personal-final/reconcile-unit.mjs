import fs from 'node:fs';
const root='test-results/personal-final/gates';
const paths=['unit.json','unit-recheck.json','unit-recheck-2.json','unit-recheck-3.json','unit-final-changed.json','unit-final-records.json','unit-final-blocks.json'];
const files=new Map();const runs=[];
for(const name of paths){const data=JSON.parse(fs.readFileSync(`${root}/${name}`,'utf8'));runs.push({file:`${root}/${name}`,passed:data.numPassedTests,failed:data.numFailedTests,skipped:data.numPendingTests});for(const file of data.testResults)files.set(file.name,{...file,evidence:`${root}/${name}`});}
const tests=[...files.values()].flatMap(f=>f.assertionResults.map(t=>({...t,file:f.name,evidence:f.evidence})));
const counts={passed:tests.filter(t=>t.status==='passed').length,failed:tests.filter(t=>t.status==='failed').length,skipped:tests.filter(t=>!['passed','failed'].includes(t.status)).length,total:tests.length,testFiles:files.size};
const report={basis:'Full checkpoint plus replacement of affected whole-file results by the latest failure-specific follow-up, and addition of one new completion-guard test file. No duplicate test counting; not a second full-suite execution. B02 tests remain excluded.',...counts,runs,files:[...files.values()].map(f=>({file:f.name.replaceAll('\\','/').replace(/^D:\/New folder\/planner\//,''),evidence:f.evidence,passed:f.assertionResults.filter(t=>t.status==='passed').length,failed:f.assertionResults.filter(t=>t.status==='failed').length,skipped:f.assertionResults.filter(t=>!['passed','failed'].includes(t.status)).length}))};
fs.writeFileSync('docs/personal-final-evidence/unit-reconciled.json',JSON.stringify(report,null,2)+'\n');
const gateFile='docs/personal-final-evidence/gates-recheck.json';const gates=JSON.parse(fs.readFileSync(gateFile,'utf8'));gates.push({name:'unit',command:'Failure-specific whole-file reruns; see unit-reconciled.json for exact artifacts and distinct counts',finishedAt:new Date().toISOString(),exitCode:counts.failed?1:0,evidence:'docs/personal-final-evidence/unit-reconciled.json'});fs.writeFileSync(gateFile,JSON.stringify(gates,null,2)+'\n');
console.log(JSON.stringify(counts));if(counts.failed)process.exitCode=1;
