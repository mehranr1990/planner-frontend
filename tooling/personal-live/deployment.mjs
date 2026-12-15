import fs from "node:fs";
import crypto from "node:crypto";
const origin = "https://planexa.ir:8443";
const evidence = { origin, observedAt: new Date().toISOString(), exactRevision: null, revisionLimitation: "No Git revision attestation is exposed by the HTTP response. Build ID and asset hashes are deployment fingerprints, not Git SHA proof.", requests: [], assets: [] };
let next = 0;
async function get(path) {
  await new Promise(resolve => setTimeout(resolve, Math.max(0, next - Date.now())));
  next = Date.now() + 700;
  const response = await fetch(new URL(path, origin), { signal: AbortSignal.timeout(30_000) });
  evidence.requests.push({ method: "GET", path, status: response.status, requestId: response.headers.get("X-Request-Id") });
  if (!response.ok) return "";
  return response.text();
}
const html = await get("/sign-in");
evidence.buildId = html.match(/\\"b\\":\\"([^\\"]+)/)?.[1] ?? html.match(/"buildId":"([^"]+)/)?.[1] ?? null;
for (const path of [...new Set([...html.matchAll(/src="([^"?]+\.js)(?:\?[^\"]*)?"/g)].map(m => m[1]))]) {
  const source = await get(path);
  evidence.assets.push({ path, bytes: Buffer.byteLength(source), sha256: crypto.createHash("sha256").update(source).digest("hex"), publicConfigSnippets: [...source.matchAll(/.{0,70}NEXT_PUBLIC_API_(?:MODE|ORIGIN).{0,110}/g)].map(m => m[0]).slice(0, 4) });
}
for (const path of ["/health/live", "/health/ready", "/api/v1/platform/maintenance", "/api/v1/platform/configuration"]) {
  const text = await get(path);
  try { const data = JSON.parse(text); evidence.requests.at(-1).topLevelKeys = Object.keys(data ?? {}); } catch { /* No body retained. */ }
}
fs.writeFileSync("docs/personal-live-evidence/deployment.json", JSON.stringify(evidence, null, 2));
console.log(JSON.stringify({ assets: evidence.assets.length, buildId: evidence.buildId, exactRevision: null, requests: evidence.requests.map(r => ({ path: r.path, status: r.status })) }));
