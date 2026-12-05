import fs from 'node:fs';
const {operations,metadata}=JSON.parse(fs.readFileSync('docs/personal-final-evidence/inventory.json','utf8'));
console.log(metadata);
for(const o of operations.filter(o=>!o.adapterReady&&o.uiConnected))console.log('UI without JSON binding',o.method,o.path,o.currentCallers,o.baselineAdapters);
console.log('historical classifications',Object.fromEntries([...new Set(operations.map(o=>o.classification))].map(k=>[k,operations.filter(o=>o.classification===k).length])));
const previous=JSON.parse(fs.readFileSync('test-results/personal-final/previous-openapi.json','utf8')),current=JSON.parse(fs.readFileSync('frontend-handoff/openapi.json','utf8'));
const stable=x=>JSON.stringify(x,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))):v);
for(const o of operations){o.contractChanged=stable(previous.paths[o.path]?.[o.method.toLowerCase()])!==stable(current.paths[o.path]?.[o.method.toLowerCase()]);}
console.log('schema changed',operations.filter(o=>o.contractChanged).map(o=>`${o.method} ${o.path}`));
console.log('historical frontend-live unchanged contract',operations.filter(o=>o.classification==='FRONTEND LIVE VERIFIED'&&!o.contractChanged).length);
fs.writeFileSync('docs/personal-final-evidence/contract-reconciliation.json',JSON.stringify({tracked:operations.length,changed:operations.filter(o=>o.contractChanged).map(o=>({method:o.method,path:o.path,previousClassification:o.classification})),historicallyFrontendLive:operations.filter(o=>o.classification==='FRONTEND LIVE VERIFIED').length,unchangedHistoricallyFrontendLive:operations.filter(o=>o.classification==='FRONTEND LIVE VERIFIED'&&!o.contractChanged).length},null,2)+'\n');
