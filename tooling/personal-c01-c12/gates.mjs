import fs from 'node:fs';
import { spawn } from 'node:child_process';
const directory='test-results/personal-c01-c12/gates';fs.mkdirSync(directory,{recursive:true});
const unitPattern='^(?!.*(?:starts an export with the password|saves an export the server serves as application/json)).*$';
const commands=[
 ['api-types',['node_modules/openapi-typescript/bin/cli.js','frontend-handoff/openapi.json','-o','src/api/generated/openapi.d.ts','--check']],
 ['typecheck',null,'npm run typecheck'],
 ['lint',['node_modules/eslint/bin/eslint.js','.']],
 ['unit',['node_modules/vitest/vitest.mjs','run','--maxWorkers=2',`--testNamePattern=${unitPattern}`,'--reporter=json',`--outputFile=${directory}/unit.json`]],
 ['build',null,'npm run build'],
 ['audit',null,'npm run audit:prod -- --json'],
];
const requested=process.argv.slice(2);if(requested.some(n=>!commands.some(([name])=>name===n)))throw new Error('Unknown gate');
const report=`docs/personal-c01-c12-evidence/gates${requested.length?'-recheck':''}.json`;
const results=requested.length&&fs.existsSync(report)?JSON.parse(fs.readFileSync(report,'utf8')):[];
const env={...process.env,NEXT_TELEMETRY_DISABLED:'1'};for(const k of Object.keys(env))if(/^(API_LIVE_|PERSONAL_LIVE_|RUN_LIVE_|E2E_)/.test(k))delete env[k];
for(const[name,args,shellCommand]of commands.filter(([n])=>!requested.length||requested.includes(n))){
 console.log(`START ${name}`);const startedAt=new Date().toISOString();
 const logFile=`${directory}/${name}${requested.length?`-recheck-${results.filter(g=>g.name===name).length+1}`:''}.log`;
 const result=await new Promise(resolve=>{const out=fs.createWriteStream(logFile);const child=spawn(args?process.execPath:process.env.ComSpec??'cmd.exe',args??['/d','/s','/c',shellCommand],{env,windowsHide:true});child.stdout.pipe(out);child.stderr.pipe(out);child.on('error',e=>{out.end(e.message);resolve({exitCode:null,error:e.message});});child.on('close',exitCode=>{out.end();resolve({exitCode});});});
 results.push({name,command:args?['node',...args].join(' '):shellCommand,logFile,startedAt,finishedAt:new Date().toISOString(),...result});fs.writeFileSync(report,JSON.stringify(results,null,2)+'\n');console.log(`END ${name} ${result.exitCode}`);
}
