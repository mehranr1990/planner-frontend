import fs from 'node:fs';
import crypto from 'node:crypto';
import ts from 'typescript';
const contract=JSON.parse(fs.readFileSync('frontend-handoff/openapi.json','utf8'));
const historical=JSON.parse(fs.readFileSync('docs/personal-gap-evidence/matrix.json','utf8'));
const manifest=JSON.parse(fs.readFileSync('docs/personal-c01-c12-evidence/service-bindings.json','utf8'));
const prior=JSON.parse(fs.readFileSync('docs/personal-final-evidence/inventory.json','utf8'));
const delta=JSON.parse(fs.readFileSync('docs/personal-c01-c12-evidence/contract.json','utf8'));
const serviceIndex=new Map(Object.entries(manifest).flatMap(([family,entries])=>entries.map(e=>[`${family}.${e.name}`,`${e.method.toUpperCase()} ${e.path}`])));
const files=dir=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(`${dir}/${e.name}`):[`${dir}/${e.name}`]);
const literal=n=>n&&(ts.isStringLiteral(n)||ts.isNoSubstitutionTemplateLiteral(n))?[n.text]:n&&ts.isConditionalExpression(n)?[...literal(n.whenTrue),...literal(n.whenFalse)]:[];
const parts=n=>ts.isPropertyAccessExpression(n)?[...parts(n.expression),n.name.text]:ts.isNonNullExpression(n)?parts(n.expression):ts.isIdentifier(n)?[n.text]:[];
const bindings=new Map();const callers=new Map();const forms=[];
const add=(map,key,at)=>map.set(key,[...new Set([...(map.get(key)??[]),at])]);
const personalFolders=new Set(['notes','tasks','inbox','brain-dump','calendar','my-day','review','shutdown','focus','journal','habits','goals','insights','finance','settings','auth','personal','personal-runtime','personal-services','support','push','personal-work','planning','sheets']);
for(const file of files('src').filter(f=>/\.tsx?$/.test(f)&&!/(?:\.test|\.live|\.d|\.stories)\.tsx?$/.test(f)&&!f.includes('/generated/'))){
 const source=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,file.endsWith('tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
 const visit=n=>{
  const at=`${file}:${source.getLineAndCharacterOfPosition(n.getStart()).line+1}`;
  if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)){
   const names=parts(n.expression);
   if(names.at(-1)==='request')for(const method of literal(n.arguments[0]))for(const path of literal(n.arguments[1])){
    const operation=`${method.toUpperCase()} ${path}`;add(bindings,operation,at);
    if(file.startsWith('src/features/'))add(callers,operation,at);
   }
   const operation=serviceIndex.get(names.slice(-2).join('.'));
   if(operation&&file.startsWith('src/features/'))add(callers,operation,at);
  }
  if(ts.isJsxElement(n)&&n.openingElement.tagName.getText(source)==='form'&&personalFolders.has(file.split('/')[2])){
   const method=n.openingElement.attributes.properties.find(a=>ts.isJsxAttribute(a)&&a.name.getText(source)==='method');
   forms.push({at,method:method?.initializer?.text??'implicit GET'});
  }
  ts.forEachChild(n,visit);
 };visit(source);
}
const operations=prior.operations.map(o=>({...o}));
for(const key of delta.added.filter(k=>!k.includes('/admin/'))){const [method,path]=key.split(' ');operations.push({method,path,module:path.split('/')[3],classification:'NEW C01-C12',adapters:[],baselineAdapters:[],routes:'C01-C12 integrated Personal workflow'});}
if(!operations.some(o=>o.path==='/api/v1/goals/{id}/target-history'))operations.push({method:'GET',path:'/api/v1/goals/{id}/target-history',module:'goals',classification:'NOT PREVIOUSLY LIVE VERIFIED',adapters:[],baselineAdapters:[],routes:'Goal detail / target history'});
for(const o of operations){
 if(!contract.paths[o.path]?.[o.method.toLowerCase()])throw new Error(`Missing canonical operation ${o.method} ${o.path}`);
 const key=`${o.method} ${o.path}`;
 o.currentAdapters=bindings.get(key)??[];o.currentCallers=callers.get(key)??[];
 o.historicalUi=!!o.baselineAdapters?.length&&!o.classification?.startsWith('INTENTIONALLY')&&!o.classification?.startsWith('NOT TESTED');
 o.adapterReady=o.currentAdapters.length>0;
 o.uiConnected=o.currentCallers.length>0||o.historicalUi||!!o.uiSource;
 o.ownerDeferred=/task-templates|saved-task-filters|me\/exports?(?:\/|$)/.test(o.path);
 o.backendBlocked=false;
 o.browserOwned=o.method==='GET'&&['/api/v1/auth/verify-email','/api/v1/auth/reset-password/{token}'].includes(o.path);
 o.intentionallyUnsupported=o.classification==='INTENTIONALLY UNSUPPORTED';
 o.legacySuperseded=['/api/v1/planning/capacity','/api/v1/planning/capacity/availability'].includes(o.path);
 o.presentCaller=o.uiConnected;
 if(o.browserOwned){o.uiConnected=true;o.currentCallers=['src/features/auth/screens/recovery-screens.tsx (browser-owned link admission; no JSON GET substitution)'];}
 if(o.ownerDeferred)o.uiConnected=false;
 if(o.backendBlocked)o.uiConnected=false;
 if(o.path==='/api/v1/spaces/{spaceId}/retention'&&o.method==='PUT'){o.uiConnected=false;o.singlePolicy=true;}
 o.status=o.singlePolicy?'SINGLE APPROVED POLICY / NO INTERACTIVE CHANGE AVAILABLE':o.ownerDeferred?'OWNER-DEFERRED':o.backendBlocked?'BACKEND CONTRACT GAP':o.intentionallyUnsupported?'INTENTIONALLY UNSUPPORTED':o.legacySuperseded?'LEGACY SUPERSEDED':o.browserOwned?'BROWSER-OWNED CALLBACK':o.uiConnected?'UI CONNECTED — LIVE RECHECK REQUIRED':'ADAPTER ONLY — REVIEW';
}
const counts={trackedPersonalOperations:operations.length,adapterBindings:operations.filter(o=>o.adapterReady).length,uiConnected:operations.filter(o=>o.uiConnected).length,browserOwnedCallbacks:operations.filter(o=>o.browserOwned).length,ownerDeferred:operations.filter(o=>o.ownerDeferred).length,backendBlocked:operations.filter(o=>o.backendBlocked).length,intentionallyUnsupported:operations.filter(o=>o.intentionallyUnsupported).length,legacySuperseded:operations.filter(o=>o.legacySuperseded).length,auditedPostForms:forms.length,implicitGetForms:forms.filter(f=>f.method.toLowerCase()!=='post').length};
fs.writeFileSync('docs/personal-c01-c12-evidence/inventory.json',JSON.stringify({metadata:{...counts,canonicalSha256:crypto.createHash('sha256').update(fs.readFileSync('frontend-handoff/openapi.json')).digest('hex')},forms,operations},null,2)+'\n');
console.log(JSON.stringify(counts));
for(const o of operations.filter(o=>!o.uiConnected&&!o.ownerDeferred))console.log(`${o.method} ${o.path} | bound=${o.adapterReady} | ${o.classification} | ${o.routes}`);
