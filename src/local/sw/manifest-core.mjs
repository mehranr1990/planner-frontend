// Pure logic behind scripts/local-sw-manifest.mjs (kept here so vitest can test it).
// Plain ESM with no dependencies: it also runs inside the Docker build with bare node.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** Every file under dir (posix-style relative paths, sorted). Source maps are skipped. */
export function listFiles(dir) {
  const out = [];
  (function walk(d) {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (!e.name.endsWith(".map")) out.push(relative(dir, full).split(sep).join("/"));
    }
  })(dir);
  return out.sort();
}

const STATIC_PATH = /static\/(?:chunks|media)\/[A-Za-z0-9_~.%-]+\.[A-Za-z0-9]+/g;

/** `static/chunks|media/<file>` paths named anywhere in a client-reference manifest or build-manifest text. */
export function staticPathsIn(text) {
  return new Set(text.match(STATIC_PATH) || []);
}

const TOKEN = /[A-Za-z0-9_~.%-]+\.(?:js|css|woff2?|ttf|otf|png|jpe?g|gif|svg|webp|avif|ico)\b/g;

/**
 * Transitive closure over file contents. Turbopack names lazy chunks / fonts inside chunk and CSS
 * text (bare file names in JS, `../media/<file>` in CSS), so every token that equals the name of a
 * real file in static/{chunks,media} is followed. `read(rel)` returns the text of "static/..." rel.
 * Returns { all: Set, scanAdded: Set } where scanAdded = files found only by scanning.
 */
export function closeOverReferences(seeds, knownRel, read) {
  const byBase = new Map();
  for (const rel of knownRel) {
    const base = rel.slice(rel.lastIndexOf("/") + 1);
    if (!byBase.has(base)) byBase.set(base, []);
    byBase.get(base).push(rel);
  }
  const all = new Set(seeds);
  const scanAdded = new Set();
  const queue = Array.from(seeds);
  while (queue.length) {
    const rel = queue.pop();
    if (!/\.(?:js|css)$/.test(rel)) continue;
    const text = read(rel);
    if (!text) continue;
    for (const token of text.match(TOKEN) || []) {
      for (const hit of byBase.get(token) || []) {
        if (all.has(hit)) continue;
        all.add(hit);
        scanAdded.add(hit);
        queue.push(hit);
      }
    }
  }
  return { all, scanAdded };
}

/** Identity: content hash over sorted (url, file hash) + shell mapping + deployment id. Never BUILD_ID. */
export function computeIdentity({ version, assets, shellUrls = [], deploymentId = "", shellHashes = [] }) {
  const lines = assets.map((a) => a.url + "\0" + a.hash).sort();
  const shells = shellHashes.map((s) => "shell:" + s.url + "\0" + s.hash).sort();
  const mapping = shellUrls.map((s) => "map:" + s.prefix + "\0" + s.shell).sort();
  const contentHash = sha256([...lines, ...shells, ...mapping, "dpl:" + deploymentId].join("\n"));
  return { version, contentHash, cacheId: `${version}-${contentHash.slice(0, 12)}` };
}

export const toStaticUrl = (rel) => "/_next/" + rel.split("/").map(encodeURIComponent).join("/");

/** Pick the client-reference manifests that belong to the local route groups (posix rel to server/app). */
export function isLocalRouteManifest(relPath, routeGroups) {
  return /(^|\/)page_client-reference-manifest\.js$/.test(relPath) && routeGroups.some((g) => relPath.startsWith(g + "/"));
}

/**
 * Build the manifest from a production dist dir. `fixtureFs` is not needed: everything is read from disk.
 * opts: { distDir, publicDir, version, deploymentId, routes: { shellUrls, routeGroups, extraAssets } }
 */
export function buildManifest({ distDir, publicDir, version, deploymentId = "", routes }) {
  const staticDir = join(distDir, "static");
  const appDir = join(distDir, "server", "app");
  if (!existsSync(staticDir)) throw new Error("missing " + staticDir);
  if (!existsSync(appDir)) throw new Error("missing " + appDir);

  const staticRel = listFiles(staticDir).map((r) => "static/" + r);
  const knownRel = staticRel.filter((r) => /^static\/(chunks|media)\//.test(r));
  const readStatic = (rel) => readFileSync(join(distDir, rel), "utf8");

  const manifests = listFiles(appDir).filter((r) => isLocalRouteManifest(r, routes.routeGroups));
  if (!manifests.length) throw new Error("no page_client-reference-manifest.js under server/app/" + routes.routeGroups.join(", ") + ": is the local route group built?");

  const seeds = new Set();
  for (const m of manifests) staticPathsIn(readFileSync(join(appDir, m), "utf8")).forEach((p) => seeds.add(p));

  // Framework bootstrap every app-router document loads.
  const bm = join(distDir, "build-manifest.json");
  if (existsSync(bm)) {
    const j = JSON.parse(readFileSync(bm, "utf8"));
    for (const p of [...(j.polyfillFiles || []), ...(j.rootMainFiles || []), ...(j.lowPriorityFiles || [])]) if (/^static\//.test(p)) seeds.add(p);
  }
  const seedList = Array.from(seeds).filter((r) => existsSync(join(distDir, r)));
  const missingSeeds = Array.from(seeds).filter((r) => !existsSync(join(distDir, r)));

  const { all, scanAdded } = closeOverReferences(seedList, knownRel, readStatic);

  const assets = [];
  for (const rel of Array.from(all).sort()) {
    const buf = readFileSync(join(distDir, rel));
    assets.push({ url: toStaticUrl(rel), hash: sha256(buf), bytes: buf.length });
  }

  // Public side: web manifest, favicon, the icons the manifest names, configured extras.
  const addPublic = (url, buf) => {
    if (!assets.some((a) => a.url === url)) assets.push({ url, hash: sha256(buf), bytes: buf.length });
  };
  const body = join(appDir, "manifest.webmanifest.body");
  let webManifest = null;
  if (existsSync(body)) webManifest = readFileSync(body);
  else if (existsSync(join(publicDir, "manifest.webmanifest"))) webManifest = readFileSync(join(publicDir, "manifest.webmanifest"));
  const publicUrls = new Set(routes.extraAssets || []);
  if (webManifest) {
    addPublic("/manifest.webmanifest", webManifest);
    for (const icon of JSON.parse(webManifest.toString("utf8")).icons || []) if (typeof icon.src === "string" && icon.src.startsWith("/")) publicUrls.add(icon.src);
  }
  const favicon = [join(publicDir, "favicon.ico"), join(appDir, "favicon.ico.body")].find((p) => existsSync(p));
  if (favicon) addPublic("/favicon.ico", readFileSync(favicon));
  for (const url of Array.from(publicUrls).sort()) {
    const file = join(publicDir, ...url.split("/").filter(Boolean));
    if (!existsSync(file)) throw new Error("public asset listed but missing: " + url);
    addPublic(url, readFileSync(file));
  }
  assets.sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));

  // Prerendered shell documents change without any chunk changing (server-rendered text), so they
  // join the identity when the build emitted them as static HTML.
  const shellHashes = [];
  for (const s of routes.shellUrls) {
    const f = join(appDir, s.shell.replace(/^\//, "") + ".html");
    if (existsSync(f)) shellHashes.push({ url: s.shell, hash: sha256(readFileSync(f)) });
  }

  const identity = computeIdentity({ version, assets, shellUrls: routes.shellUrls, deploymentId, shellHashes });
  const totalBytes = assets.reduce((n, a) => n + a.bytes, 0);
  const staticBytes = staticRel.reduce((n, r) => n + statSync(join(distDir, r)).size, 0);
  const shells = Array.from(new Set(routes.shellUrls.map((s) => s.shell)));

  return {
    ...identity,
    deploymentId,
    shellUrls: routes.shellUrls,
    assets: assets.map((a) => a.url),
    stats: {
      assetCount: assets.length,
      shellCount: shells.length,
      expectedCacheEntries: assets.length + shells.length,
      totalBytes,
      staticDirFiles: staticRel.length,
      staticDirBytes: staticBytes,
      routeManifests: manifests.length,
      seedCount: seedList.length,
      scanAddedCount: scanAdded.size,
      seedsMissingOnDisk: missingSeeds.length,
      shellHtmlInIdentity: shellHashes.length,
    },
  };
}
