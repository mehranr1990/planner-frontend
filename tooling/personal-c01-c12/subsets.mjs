import fs from 'node:fs';
import openapiTS, { astToString } from 'openapi-typescript';
const contract=JSON.parse(fs.readFileSync('frontend-handoff/openapi.json','utf8'));
const delta=JSON.parse(fs.readFileSync('docs/personal-c01-c12-evidence/contract.json','utf8'));
const affected=new Set(delta.changed.map(op=>op.slice(op.indexOf(' ')+1)));
for(const name of fs.readdirSync('src/api/generated').filter(n=>n.startsWith('openapi-p6-')&&n.endsWith('.d.ts'))){
 const path=`src/api/generated/${name}`,source=fs.readFileSync(path,'utf8');
 const paths=[...source.matchAll(/^    "(\/api\/v1\/[^"\n]+)": \{/gm)].map(m=>m[1]);
 if(!paths.some(p=>affected.has(p)))continue;
 const subset={...contract,paths:Object.fromEntries(paths.map(p=>[p,contract.paths[p]]))};
 fs.writeFileSync(path,astToString(await openapiTS(subset)));
 console.log(`${name}: ${paths.length} paths reconciled`);
}
