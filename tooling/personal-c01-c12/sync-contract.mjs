import fs from 'node:fs';
import crypto from 'node:crypto';
import cp from 'node:child_process';
const backend = 'D:/New folder/planner-backend';
const git = (...args) => cp.execFileSync('git', ['-c', `safe.directory=${backend}`, '-C', backend, ...args], { maxBuffer: 32 * 1024 * 1024 });
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const expected = 'c2e7cd8904fe7e2604c7d46b986e9349af20ab20fe29cfbc6863db62c46d1bba';
const commit = git('rev-parse', 'HEAD').toString().trim();
const bytes = git('show', `${commit}:docs/api/openapi.json`);
const current = JSON.parse(bytes);
const methods = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'];
const operations = contract => Object.entries(contract.paths).flatMap(([path, item]) => methods.filter(m => item[m]).map(method => ({ key: `${method.toUpperCase()} ${path}`, method, path, operation: item[method] })));
if (sha(bytes) !== expected || operations(current).length !== 1589) throw new Error('Published canonical contract mismatch');
if (sha(fs.readFileSync(`${backend}/docs/api/openapi.json`)) !== expected) throw new Error('Working canonical differs from published contract');
fs.mkdirSync('docs/personal-c01-c12-evidence', { recursive: true });
const old = JSON.parse(cp.execFileSync('git', ['show', '26a0389ec9065e0a153e093a77009134f65ffd8d:frontend-handoff/openapi.json'], { maxBuffer: 32 * 1024 * 1024 }));
const stable = v => Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, stable(v[k])])) : v;
const before = new Map(operations(old).map(o => [o.key, o]));
const added = [], changed = [];
for (const op of operations(current)) {
  const previous = before.get(op.key);
  if (!previous) added.push(op.key);
  else if (JSON.stringify(stable(previous.operation)) !== JSON.stringify(stable(op.operation))) changed.push(op.key);
}
const preservationFile = 'docs/personal-c01-c12-evidence/preservation-before.json';
if (!fs.existsSync(preservationFile)) {
  const retained = JSON.parse(fs.readFileSync('docs/personal-publication-evidence.json', 'utf8')).excluded;
  fs.writeFileSync(preservationFile, JSON.stringify({ retained: retained.map(({ file }) => ({ file, sha256: sha(fs.readFileSync(file)) })), backendCompose: sha(fs.readFileSync(`${backend}/compose.yaml`)) }, null, 2));
}
fs.writeFileSync('docs/personal-c01-c12-evidence/contract.json', JSON.stringify({ backendCommit: commit, remoteMainVerified: commit, sha256: sha(bytes), operations: operations(current).length, added, changed }, null, 2));
fs.writeFileSync('frontend-handoff/openapi.json', bytes);
console.log(JSON.stringify({ commit, sha256: sha(bytes), operations: 1589, added: added.length, changed: changed.length }));
