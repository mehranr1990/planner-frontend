// Keep the previous release's hashed /_next/static files reachable (see docs/p13-release-asset-retention.md).
// Usage: node scripts/retain-release-assets.mjs --current .next [--previous /previous/app/.next]
// Without --previous it only records this build's own files (first release / no previous image).
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { recordOwnAssets, retainPrevious } from "../src/local/sw/retain-core.mjs";

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const current = opt("--current");
const previous = opt("--previous");
if (!current) {
  console.error("usage: node scripts/retain-release-assets.mjs --current <distDir> [--previous <previousDistDir>]");
  process.exit(2);
}
const currentDist = resolve(current);
if (!previous || !existsSync(resolve(previous, "static"))) {
  const own = recordOwnAssets(currentDist);
  console.log(JSON.stringify({ retained: 0, own: own.length, note: "no previous release found" }));
} else {
  console.log(JSON.stringify(retainPrevious(currentDist, resolve(previous))));
}
