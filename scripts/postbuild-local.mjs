// Runs automatically after `npm run build` (npm "postbuild" hook; Vercel and self-hosting both run the build script).
// Generates public/local-precache.js + .json, which the service worker needs for offline use of the local shell:
// without it the installed PWA cannot start without a connection. Hosting-neutral: it only reads the build output.
// Dist dir = the same switch next.config.ts uses (P13_DIST), default ".next".
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(root, process.env.P13_DIST || ".next");
if (!existsSync(join(dist, "required-server-files.json"))) {
  console.error(`[postbuild-local] ${dist} has no Next build output: nothing to precache.`);
  process.exit(1);
}
execFileSync(process.execPath, [join(root, "scripts", "local-sw-manifest.mjs"), dist], { cwd: root, stdio: "inherit", env: process.env });
