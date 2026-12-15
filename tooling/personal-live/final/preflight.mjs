import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
const dir = 'docs/personal-final-live-evidence';
fs.mkdirSync(dir, { recursive: true });
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const preserved = JSON.parse(fs.readFileSync('docs/personal-c01-c12-evidence/preservation-before.json', 'utf8'));
const preservation = Object.fromEntries(Object.entries(preserved).map(([key, entries]) => [key, Array.isArray(entries) ? entries.map(e => e.file && e.sha256 ? { ...e, exists: fs.existsSync(e.file), matches: fs.existsSync(e.file) && hash(fs.readFileSync(e.file)) === e.sha256 } : e) : entries]));
fs.writeFileSync(`${dir}/preservation.json`, JSON.stringify(preservation, null, 2));
const origin = 'https://planexa.ir:8443';
const result = { observedAt: new Date().toISOString(), origin, localClient: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), localBackend: fs.readFileSync('D:/New folder/planner-backend/.git/refs/heads/main', 'utf8').trim(), canonicalSha256: hash(fs.readFileSync('D:/New folder/planner-backend/docs/api/openapi.json')), requests: [], assets: [], exactServedClientRevision: null, exactServedBackendRevision: null, liveMigrations: null };
let next = 0;
async function get(path, purpose) {
  await new Promise(resolve => setTimeout(resolve, Math.max(0, next - Date.now())));
  next = Date.now() + 800;
  const record = { method: 'GET', path, purpose, startedAt: new Date().toISOString() };
  result.requests.push(record);
  try {
    const response = await fetch(new URL(path, origin), { signal: AbortSignal.timeout(25000), redirect: 'manual', headers: { Origin: origin } });
    Object.assign(record, { status: response.status, contentType: response.headers.get('content-type'), requestId: response.headers.get('x-request-id'), server: response.headers.get('server'), cacheControl: response.headers.get('cache-control') });
    if ([429, 503].includes(response.status)) {
      const retry = response.headers.get('retry-after');
      next = Math.max(next, Date.now() + (retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : retry ? Math.max(0, Date.parse(retry) - Date.now()) : 60000));
    }
    const body = await response.text();
    if (record.contentType?.includes('application/json')) {
      try { const json = JSON.parse(body); Object.assign(record, { topLevelKeys: json && typeof json === 'object' ? Object.keys(json) : [], errorCode: json?.error?.code ?? null, nullBody: json === null }); } catch { record.invalidJson = true; }
    }
    return response.ok ? body : '';
  } catch (e) { Object.assign(record, { networkError: e.name, code: e.cause?.code ?? null }); return ''; }
  finally { fs.writeFileSync(`${dir}/deployment.json`, JSON.stringify(result, null, 2)); }
}
const html = await get('/sign-in', 'Public availability and served build fingerprint');
result.buildId = html.match(/\\"b\\":\\"([^\\"]+)/)?.[1] ?? html.match(/"buildId":"([^"]+)/)?.[1] ?? null;
for (const path of new Set([...html.matchAll(/src="([^"?]+\.js)(?:\?[^\"]*)?"/g)].map(m => m[1]))) {
  const body = await get(path, 'Public Client asset fingerprint');
  if (!body) continue;
  const local = `.next${path.replace('/_next', '')}`;
  result.assets.push({ path, bytes: Buffer.byteLength(body), sha256: hash(body), localAssetExists: fs.existsSync(local), matchesLocalAsset: fs.existsSync(local) && hash(fs.readFileSync(local)) === hash(body), liveModeLiteral: /["']live["']/.test(body), aggregatePathsPresent: ['/api/v1/me/work/aggregate', '/api/v1/me/calendar/aggregate', '/api/v1/capture/{id}/voice-cleanup'].filter(p => body.includes(p)) });
}
for (const path of ['/health/live', '/health/ready', '/api/v1/auth/get-session', '/api/v1/platform/maintenance', '/api/v1/platform/configuration?clientVersion=1', '/api/v1/support/categories', '/api/v1/moderation/reasons?kind=ACCOUNT', '/api/v1/me/work/aggregate?resourceKind=TASK', '/api/v1/me/calendar/aggregate?from=2026-12-09&to=2026-12-10&timezone=Asia%2FTehran', '/api/v1/me/work/workload?from=2026-12-09&to=2026-12-10', '/sw.js']) await get(path, path.startsWith('/health') ? 'Optional public health; hidden endpoints are not defects' : 'Anonymous diagnostic only; not authenticated acceptance');
fs.writeFileSync(`${dir}/deployment.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify({ buildId: result.buildId, assets: result.assets.length, requests: result.requests.map(({ path, status, errorCode }) => ({ path, status, errorCode })), exactServedClientRevision: null, exactServedBackendRevision: null }, null, 2));
