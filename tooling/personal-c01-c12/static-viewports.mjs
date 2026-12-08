import fs from 'node:fs';
import { resolve } from 'node:path';
import http from 'node:http';
const root=resolve('test-results/personal-c01-c12/viewports');
if(process.argv[2]==='serve'){
 http.createServer((req,res)=>{const file=(req.url??'/').slice(1);if(!/^[a-z0-9.-]+\.(?:html|css)$/.test(file)){res.writeHead(404).end();return;}try{res.writeHead(200,{'Content-Type':file.endsWith('.css')?'text/css':'text/html; charset=utf-8'}).end(fs.readFileSync(resolve(root,file)));}catch{res.writeHead(404).end();}}).listen(43829,'127.0.0.1');
}else{
 const {compile}=await import('@tailwindcss/node');const candidates=new Set();
 for(const name of fs.readdirSync(root).filter(n=>/^(en|fa)-.*\.html$/.test(n))){let html=fs.readFileSync(resolve(root,name),'utf8');html=html.replace('map(n=>n.textContent).join','map(n=>n.value??n.textContent).join');fs.writeFileSync(resolve(root,name),html);for(const match of html.matchAll(/class="([^"]*)"/g))for(const c of match[1].split(/\s+/))candidates.add(c);}
 const compiler=await compile(fs.readFileSync('src/styles/globals.css','utf8'),{base:resolve('src/styles'),onDependency(){}});fs.writeFileSync(resolve(root,'render.css'),compiler.build([...candidates]));
 const cases=['en','fa'].flatMap(locale=>['day','week','month','agenda'].flatMap(view=>[320,375,390,430,768,1440].map(width=>({locale,view,width}))));cases.push(...['en','fa'].flatMap(locale=>['work','support','evidence','voice','communications'].flatMap(view=>[390,1440].map(width=>({locale,view,width})))));
 fs.writeFileSync(resolve(root,'host.html'),`<!doctype html><meta charset="utf-8"><pre id="results"></pre><script>window.results=[];function measure(frame){const d=frame.contentDocument;const visible=n=>{const r=n.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(n).visibility!=="hidden"};const text=[...d.querySelectorAll("body *")].filter(n=>n.children.length===0&&visible(n)).map(n=>n.textContent).join("  ");return {viewport:frame.clientWidth,scrollWidth:d.documentElement.scrollWidth,dir:d.documentElement.dir,personal:text.includes("Personal native fixture"),project:text.includes("PROJECT fixture commitment"),team:text.includes("TEAM fixture commitment"),company:text.includes("COMPANY fixture commitment"),social:text.includes("SOCIAL fixture commitment")};}function collect(frame,scenario){setTimeout(()=>{results.push({...scenario,...measure(frame)});document.querySelector('#results').textContent=JSON.stringify(results)},50)}</script>${cases.map(c=>`<iframe title="${c.locale}-${c.view}-${c.width}" style="display:block;border:0;width:${c.width}px;height:1200px" src="${c.locale}-${c.view}.html" onload='collect(this,${JSON.stringify(c)})'></iframe>`).join('')}`);
 console.log(`${cases.length} static component frames prepared`);
}
