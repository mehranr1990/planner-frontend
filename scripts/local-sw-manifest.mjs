// P13: generate public/local-precache.js (+ .json) for public/sw.js from a production build.
// Usage: node scripts/local-sw-manifest.mjs <distDir> [version]
// Order: `next build` -> this script -> `next start` (next start only serves public/ files that
// exist at startup). Shell routes / route groups come from scripts/local-shell-routes.json.
// Deterministic: no timestamps; same dist + version => byte-identical output.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildManifest } from "../src/local/sw/manifest-core.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [distArg, versionArg] = process.argv.slice(2);
if (!distArg) {
  console.error("usage: node scripts/local-sw-manifest.mjs <distDir> [version]");
  process.exit(2);
}
const distDir = resolve(distArg);
const publicDir = join(root, "public");
const version = versionArg || process.env.NEXT_PUBLIC_APP_VERSION || JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;

let deploymentId = process.env.NEXT_DEPLOYMENT_ID || "";
try {
  const rsf = JSON.parse(readFileSync(join(distDir, "required-server-files.json"), "utf8"));
  deploymentId = (rsf.config && rsf.config.deploymentId) || deploymentId;
} catch {}

const routes = JSON.parse(readFileSync(join(root, "scripts", "local-shell-routes.json"), "utf8"));
// P16 takeover (NEXT_PUBLIC_LOCAL_TAKEOVER=1 at BUILD time, same switch as next.config.ts rewrites): the real /personal/** and
// /projects/** URLs are answered by the local entry, so the service worker must serve that shell for them offline too.
// Team/Company/Social/Shared/Messages/... routes are deliberately NOT mapped: they stay online-only. Default (off) adds nothing.
if (process.env.NEXT_PUBLIC_LOCAL_TAKEOVER === "1") {
  const shell = routes.shellUrls[0]?.shell ?? "/local-entry";
  for (const prefix of ["/personal", "/projects"]) {
    if (!routes.shellUrls.some((s) => s.prefix === prefix)) routes.shellUrls.push({ prefix, shell });
  }
}
const m = buildManifest({ distDir, publicDir, version, deploymentId, routes });

const sw = { version: m.version, contentHash: m.contentHash, cacheId: m.cacheId, deploymentId: m.deploymentId, shellUrls: m.shellUrls, assets: m.assets };
writeFileSync(join(publicDir, "local-precache.js"), "self.__LOCAL = " + JSON.stringify(sw) + ";\n");
const json = { ...sw, ...m.stats };
writeFileSync(join(publicDir, "local-precache.json"), JSON.stringify(json, null, 2) + "\n");
console.log(JSON.stringify({ version: m.version, cacheId: m.cacheId, ...m.stats }));
