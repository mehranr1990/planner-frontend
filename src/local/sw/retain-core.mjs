// Release-asset retention logic (used by scripts/retain-release-assets.mjs, tested in vitest).
// Goal: after a deploy, the PREVIOUS release's hashed /_next/static files stay reachable, so a tab
// still running the old build can lazy-load its chunks instead of getting a 404. Exactly one
// previous generation is kept: each build records the files it produced itself, and the next build
// copies only those (never the ones the previous build itself retained), so nothing accumulates.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { listFiles } from "./manifest-core.mjs";

export const OWN_LIST = "release-own-assets.json";

/** Record this build's own static files (idempotent: an existing record is kept). */
export function recordOwnAssets(distDir) {
  const file = join(distDir, OWN_LIST);
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")).files;
  const files = listFiles(join(distDir, "static"));
  writeFileSync(file, JSON.stringify({ files }) + "\n");
  return files;
}

/** Copy the previous release's own static files into this build's static dir; never overwrite. */
export function retainPrevious(currentDist, previousDist) {
  const own = new Set(recordOwnAssets(currentDist));
  const listFile = join(previousDist, OWN_LIST);
  // A previous image from before this mechanism has no record: its whole static dir is its own.
  const prevFiles = existsSync(listFile) ? JSON.parse(readFileSync(listFile, "utf8")).files : existsSync(join(previousDist, "static")) ? listFiles(join(previousDist, "static")) : [];
  let copied = 0;
  let skipped = 0;
  for (const rel of prevFiles) {
    const from = join(previousDist, "static", rel);
    const to = join(currentDist, "static", rel);
    if (own.has(rel) || existsSync(to) || !existsSync(from)) {
      skipped += 1;
      continue;
    }
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
    copied += 1;
  }
  return { previousFiles: prevFiles.length, copied, skipped };
}
