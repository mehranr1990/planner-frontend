import fs from 'node:fs';
const report=JSON.parse(fs.readFileSync(process.argv[2]??'test-results/personal-final/gates/unit.json','utf8'));
console.log(JSON.stringify({passed:report.numPassedTests,failed:report.numFailedTests,skipped:report.numPendingTests,total:report.numTotalTests,suites:report.numTotalTestSuites}));
for(const file of report.testResults)for(const test of file.assertionResults??[])if(test.status==='failed')console.log(JSON.stringify({file:file.name,test:test.fullName,message:test.failureMessages.map(x=>x.slice(0,2000))}));
