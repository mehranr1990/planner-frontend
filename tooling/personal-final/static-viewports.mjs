import fs from 'node:fs';
import { resolve } from 'node:path';
import http from 'node:http';
const root=resolve('test-results/personal-final/viewports');
if(process.argv[2]==='serve'){
 http.createServer((req,res)=>{const file=(req.url??'/').slice(1);if(!/^[a-z0-9.-]+\.(?:html|css)$/.test(file)){res.writeHead(404).end();return;}try{res.writeHead(200,{'Content-Type':file.endsWith('.css')?'text/css':'text/html; charset=utf-8'}).end(fs.readFileSync(resolve(root,file)));}catch{res.writeHead(404).end();}}).listen(43819,'127.0.0.1');
}else{
 const {compile}=await import('@tailwindcss/node');const candidates=new Set();
 for(const name of fs.readdirSync(root).filter(n=>/^(en|fa)-.*\.html$/.test(n))){let html=fs.readFileSync(resolve(root,name),'utf8');html=html.replace('map(n=>n.textContent).join','map(n=>n.value??n.textContent).join');fs.writeFileSync(resolve(root,name),html);for(const match of html.matchAll(/class="([^"]*)"/g))for(const c of match[1].split(/\s+/))candidates.add(c);}
 const compiler=await compile(fs.readFileSync('src/styles/globals.css','utf8'),{base:resolve('src/styles'),onDependency(){}});fs.writeFileSync(resolve(root,'render.css'),compiler.build([...candidates]));
 const cases=['en','fa'].flatMap(locale=>['day','week','month','agenda','notes','support'].flatMap(view=>[320,375,390,430,768].map(width=>({locale,view,width}))));cases.push({locale:'en',view:'month',width:1440},{locale:'fa',view:'month',width:1440});
 fs.writeFileSync(resolve(root,'host.html'),`<!doctype html><meta charset="utf-8"><pre id="results"></pre><script>window.results=[];function collect(frame,scenario){setTimeout(()=>{results.push({...scenario,...JSON.parse(frame.contentDocument.querySelector('#evidence').textContent)});document.querySelector('#results').textContent=JSON.stringify(results)},50)}</script>${cases.map(c=>`<iframe title="${c.locale}-${c.view}-${c.width}" style="display:block;border:0;width:${c.width}px;height:1200px" src="${c.locale}-${c.view}.html" onload='collect(this,${JSON.stringify(c)})'></iframe>`).join('')}`);
 console.log(`${cases.length} static component frames prepared`);
}
