// Targeted adapter/runtime acceptance only. No browser journey or E2E suite.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {expect,it} from 'vitest';
import {z} from 'zod';
import {createApiClient} from '@/api/client';
import {signIn,signOut,getMe} from '@/features/auth/auth-api';
import {createApiPersonalGapServices} from '@/data/api/api-personal-gap-services';
import {encodeVoiceWav} from '@/features/sheets/voice-wav';

const supportOnly=process.env.QA_STORAGE_SUPPORT_ONLY==='1';
const output=supportOnly?'docs/personal-live-storage-support-recheck-evidence.json':'docs/personal-live-storage-recheck-evidence.json';
const contract=JSON.parse(fs.readFileSync('frontend-handoff/openapi.json','utf8'));
const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
it('isolated Support evidence and new Voice Capture natural worker cleanup',async()=>{
 if(fs.existsSync(output))throw Error('Evidence already exists; preserve and inspect it instead of rerunning mutations');
 const origin='https://planexa.ir:8443';
 const report:{startedAt:string;requests:object[];fixtures:Record<string,string>[];checks:object[];steps:object[];limitations:string[];finishedAt?:string}={startedAt:new Date().toISOString(),requests:[],fixtures:[],checks:[],steps:[],limitations:[
  'Ordinary owner authorized a fresh adapter session after existing browser control was unavailable. No rendered Voice UI acceptance.',
  'Second ordinary session not supplied; foreign-owner denials not newly exercised.',
  'Scanner CLEAN probes are owner-supplied Backend evidence. Actual provider, image provenance, migrations and physical deletion require restricted operator read-back.',
  'No explicit file DELETE, cleanup retry, worker consume/restart, configuration change or historical fixture mutation.',
 ]};
 const save=()=>fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n');
 const jar=new Map<string,string>();let next=0;let queue=Promise.resolve();
 const recordedFetch:typeof fetch=(input,init={})=>{
  const pending=queue.then(async()=>{
   await sleep(Math.max(0,next-Date.now()));next=Date.now()+750;
   const url=new URL(String(input),origin);const method=(init.method??'GET').toUpperCase();
   if(url.origin!==origin||url.pathname.startsWith('/api/v1/admin')||method==='DELETE')throw Error('Outside targeted authorization');
   const headers=new Headers(init.headers);headers.set('Origin',origin);
   if(jar.size)headers.set('Cookie',[...jar].map(([k,v])=>`${k}=${v}`).join('; '));
   if(url.pathname.endsWith('/complete')&&init.body instanceof Blob){headers.set('Content-Type','application/octet-stream');headers.set('Content-Length',String(init.body.size));}
   const startedAt=new Date().toISOString();
   const response=await fetch(url,{...init,headers,signal:AbortSignal.timeout(30000)});
   for(const line of response.headers.getSetCookie()){const [pair,...attrs]=line.split(';');const split=pair.indexOf('=');const key=pair.slice(0,split).trim();const value=pair.slice(split+1);if(!value||attrs.some(a=>/^\s*Max-Age=0$/i.test(a)))jar.delete(key);else jar.set(key,value);}
   if([429,503].includes(response.status)){const retry=response.headers.get('retry-after');next=Math.max(next,Date.now()+(retry&&/^\d+$/.test(retry)?Number(retry)*1000:retry?Math.max(0,Date.parse(retry)-Date.now()):60000));}
   let schemaValid:boolean|null=null;
   if(response.ok&&response.headers.get('content-type')?.includes('application/json')){
    const operation=Object.entries(contract.paths).find(([path])=>new RegExp('^'+path.replace(/\{[^}]+\}/g,'[^/]+')+'$').test(url.pathname));
    const schema=(operation?.[1] as Record<string,{responses?:Record<string,{content?:Record<string,{schema?:object}>}>}>|undefined)?.[method.toLowerCase()]?.responses?.[String(response.status)]?.content?.['application/json']?.schema;
    if(schema){try{schemaValid=z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]).safeParse(await response.clone().json()).success;}catch{schemaValid=null;}}
   }
   report.requests.push({startedAt,method,path:url.pathname,status:response.status,requestId:response.headers.get('x-request-id'),schemaValid,headers:{cacheControl:response.headers.get('cache-control'),contentType:response.headers.get('content-type'),attachment:response.headers.get('content-disposition')?.startsWith('attachment')??false,nosniff:response.headers.get('x-content-type-options')==='nosniff',cspPresent:!!response.headers.get('content-security-policy')}});save();
   return response;
  });queue=pending.then(()=>undefined,()=>undefined);return pending;
 };
 const client=createApiClient({origin:'',fetch:recordedFetch});
 const api=createApiPersonalGapServices(client);
 const key=()=>({'Idempotency-Key':crypto.randomUUID()});
 const step=async(name:string,run:()=>Promise<void>)=>{
  try{await run();report.steps.push({name,result:'PASS'});}
  catch(error){const e=error as {name?:string;status?:number;code?:string;requestId?:string};report.steps.push({name,result:'FAILED',error:{name:e.name,status:e.status,code:e.code,requestId:e.requestId}});}
  save();console.info('[storage-recheck] '+name+': '+(report.steps.at(-1) as {result:string}).result);
 };
 let authenticated=false;
 try{
  await signIn(client,{email:process.env.API_LIVE_EMAIL!,password:process.env.API_LIVE_PASSWORD!,rememberMe:false});authenticated=true;
  expect((await getMe(client)).id).toBe('d344c479-cb42-423b-83aa-fe1c88b95169');
  if(!supportOnly)await step('Historical metadata read only',async()=>{
   const ticket=await api.support.getTicketsById({path:{id:'ec7e67d6-25dc-40ca-8cdc-aa6202d6518b'}});
   const evidence=ticket.evidence.find(e=>e.id==='fe2a47fd-fa27-4a91-9f5b-ecc8f8500e34');
   const moderation=await api.moderation.getReportsById({path:{id:'9a47ef66-794c-447f-980c-69b14442f2cf'}});
   const modEvidence=moderation.evidence.find(e=>e.id==='b81bd7a4-5036-4984-9e0a-8aafcdb0e2a9');
   // This read-only diagnostic route is not a typed production Client binding.
   let failedState:string|null=null;try{const r=await recordedFetch('/api/v1/files/voice/f122a925-915f-4d47-baae-f1ddf3d5b198',{method:'GET',credentials:'include',cache:'no-store'});if(r.ok)failedState=(await r.json()).status;}catch{}
   report.checks.push({kind:'historical-preservation',ticketId:ticket.id,ticketRevision:ticket.revision,evidenceId:evidence?.id,evidenceStatus:evidence?.status,moderationEvidenceId:modEvidence?.id,moderationEvidenceStatus:modEvidence?.status,failedVoiceId:'f122a925-915f-4d47-baae-f1ddf3d5b198',failedVoiceState:failedState,allHistoricalRequestsReadOnly:true});
  });
  await step('New Support ticket evidence upload replay and exact download',async()=>{
   const queues=await api.support.getQueues({});const queue=queues.items.find(q=>q.active);expect(queue).toBeTruthy();
   const ticket=await api.support.createTickets({header:key(),body:{queueId:queue!.id,category:'QA_INTEGRATION',subject:'[QA] final storage recheck '+new Date().toISOString(),body:'[QA] harmless synthetic storage acceptance only.'}});
   report.fixtures.push({kind:'support-ticket',id:ticket.id,preserve:'true'});save();
   const bytes=new TextEncoder().encode('[QA] Harmless synthetic storage recheck evidence.\n');
   const attachment={filename:'qa-storage-recheck.txt',mediaType:'text/plain' as const,base64:Buffer.from(bytes).toString('base64')};const header=key();
   const evidence=await api.support.createTicketsByIdEvidence({path:{id:ticket.id},header,body:attachment});
   report.fixtures.push({kind:'support-evidence',id:evidence.id,ticketId:ticket.id,preserve:'true'});save();
   expect(evidence.status).toBe('AVAILABLE');expect(evidence.downloadEligible).toBe(true);
   const replay=await api.support.createTicketsByIdEvidence({path:{id:ticket.id},header,body:attachment});expect(replay.id).toBe(evidence.id);
   await expect(api.support.createTicketsByIdEvidence({path:{id:ticket.id},header,body:{...attachment,filename:'qa-changed.txt'}})).rejects.toMatchObject({status:409});
   const fresh=await api.support.getTicketsById({path:{id:ticket.id}});expect(fresh.evidence.filter(e=>e.id===evidence.id)).toHaveLength(1);
   const downloaded=await api.support.getTicketsByIdEvidence({path:{id:ticket.id},query:{evidenceId:evidence.id}});
   const downloadedBytes=new Uint8Array(await (downloaded as Blob).arrayBuffer());expect(digest(downloadedBytes)).toBe(digest(bytes));
   const request=report.requests.at(-1) as {headers:{cacheControl:string;contentType:string;attachment:boolean;nosniff:boolean;cspPresent:boolean}};
   expect(request.headers.cacheControl).toContain('no-store');expect(request.headers.contentType).toContain('application/octet-stream');expect(request.headers.attachment).toBe(true);expect(request.headers.nosniff).toBe(true);expect(request.headers.cspPresent).toBe(true);
   report.checks.push({kind:'support',ticketId:ticket.id,evidenceId:evidence.id,status:evidence.status,downloadEligible:evidence.downloadEligible,size:bytes.length,sha256:digest(bytes),exactDownload:true,sameKeyReplaySameId:true,changedBodySameKeyConflict:true,oneAttachedEvidence:true,publicStorageMetadataExposed:Object.keys(evidence).some(k=>/storage|objectKey|scanEngine/i.test(k))});
  });
  if(!supportOnly)await step('New 3244-byte Voice upload download Capture detach and natural cleanup',async()=>{
   const wav=encodeVoiceWav([new Float32Array(1600)],8000);expect(wav.size).toBe(3244);const bytes=new Uint8Array(await wav.arrayBuffer());const sha256=digest(bytes);
   const upload=(await client.request('post','/api/v1/files/voice/uploads',{header:key(),body:{filename:'qa-storage-silence.wav',mimeType:'audio/wav',expectedSize:3244,sha256}})).data;
   report.fixtures.push({kind:'voice-file',id:upload.id,cleanupAuthorized:'new synthetic file only',historical:'false'});save();
   const complete=(await client.request('post','/api/v1/files/voice/{id}/complete',{path:{id:upload.id},body:wav})).data;
   expect(complete.status).toBe('READY');expect(complete.actualSize).toBe(3244);expect(complete.sha256).toBe(sha256);expect(complete.download).toBeTruthy();
   const url=new URL(complete.download!.url,origin);expect(url.origin).toBe(origin);expect(url.pathname).toBe(`/api/v1/files/voice/${upload.id}/download`);
   const query={expires:url.searchParams.get('expires')!,signature:url.searchParams.get('signature')!};
   const downloaded=(await client.request('get','/api/v1/files/voice/{id}/download',{path:{id:upload.id},query})).data;
   expect(digest(new Uint8Array(await (downloaded as Blob).arrayBuffer()))).toBe(sha256);
   await expect(client.request('get','/api/v1/files/{id}/download',{path:{id:upload.id},query})).rejects.toMatchObject({status:404});
   const replay=(await client.request('post','/api/v1/files/voice/{id}/complete',{path:{id:upload.id},body:{}})).data;expect(replay.id).toBe(upload.id);expect(replay.status).toBe('READY');
   let capture=await api.captures.create({header:key(),body:{type:'VOICE_MEMO',text:'',voiceFileId:upload.id}});
   report.fixtures.push({kind:'capture',id:capture.id,preserve:'true'});save();expect(capture.voiceFileId).toBe(upload.id);
   capture=await api.captures.updateById({path:{id:capture.id},header:{'If-Match':`"${capture.revision}"`},body:{voiceFileId:null}});expect(capture.voiceFileId).toBeNull();
   const deadline=Date.now()+180000;let receipt;
   do{
    const receipts=await api.captures.getByIdVoiceCleanup({path:{id:capture.id}});receipt=receipts.items.find(r=>r.fileId===upload.id&&r.captureId===capture.id);
    if(receipt){report.checks.push({kind:'cleanup-observation',observedAt:new Date().toISOString(),...receipt});save();if(receipt.state==='COMPLETED'||receipt.state==='FAILED')break;}
    if(Date.now()+5000>deadline)break;await sleep(5000);
   }while(Date.now()<deadline);
   expect(receipt).toBeTruthy();expect(receipt!.state).toBe('COMPLETED');expect(receipt!.completedAt).toBeTruthy();expect(Number.isFinite(Date.parse(receipt!.completedAt!))).toBe(true);
   await expect(client.request('get','/api/v1/files/voice/{id}/download',{path:{id:upload.id},query})).rejects.toMatchObject({status:404});
   expect((await api.captures.getById({path:{id:capture.id}})).voiceFileId).toBeNull();
   report.checks.push({kind:'voice-final',fileId:upload.id,captureId:capture.id,receiptId:receipt!.id,state:receipt!.state,attempts:receipt!.attempts,completedAt:receipt!.completedAt,failureCode:receipt!.failureCode,size:3244,sha256,exactDownloadBeforeDetach:true,readyReplaySameId:true,wrongFamilyDenied:true,downloadDeniedAfterCleanup:true,downloadSignatureExpiredAtCheck:Number(query.expires)*1000<=Date.now(),captureRetained:true,physicalBlobAbsence:'Requires owner read-only metadata/filesystem probe; HTTP 404 alone is not proof',uploadTransport:'Production encoder and Client transport; rendered Voice component not exercised'});
  });
 }finally{if(authenticated){await signOut(client);report.checks.push({kind:'session',temporarySessionSignedOut:true});}report.finishedAt=new Date().toISOString();save();}
 expect(report.steps.every(s=>(s as {result:string}).result==='PASS')).toBe(true);
});
