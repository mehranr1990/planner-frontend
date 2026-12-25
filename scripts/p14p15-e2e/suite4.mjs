// P14/P15 acceptance suite 4: visual + i18n. English/Persian x LTR/RTL x phone viewport (390x844) / desktop (1280x800) x light/dark.
// For each of 13 screens: screenshot (EVIDENCE/screens), <html lang/dir>, data-theme, Persian digits in Persian (and none in English),
// no horizontal overflow at phone width (scrollWidth <= clientWidth), axe-core critical violations LISTED (never filtered out).
// "Phone" is a 390x844 desktop-engine viewport only: no device emulation, no mobile browser, no Safari claim.
// usage: node scripts/p14p15-e2e/suite4.mjs <chromium|firefox|webkit>      (needs build B)
import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { EVIDENCE, U, launch, startServer, freshProfileRoot, readDb, pollDb, open, waitShell, controlled, quickAdd, hydration, realErrors, record, step, finish, sleep } from "./lib.mjs";

const engine = process.argv[2] || "chromium";
const root = freshProfileRoot("visual-i18n", engine);
const SHOTS = path.join(EVIDENCE, "screens");
fs.mkdirSync(SHOTS, { recursive: true });
await startServer("B");

const PAGES = ["tasks", "my-day", "calendar", "inbox", "goals", "habits", "finance", "journal", "notes", "insights", "review", "focus", "settings"];
const LOCALES = { en: { locale: "en", direction: "ltr", digits: "latn" }, fa: { locale: "fa", direction: "rtl", digits: "fa" } };
const VIEWPORTS = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 800 } };
const SEED_LABEL = "visual-seed";

// ---- seed once into the shared profile (tasks, inbox item, expense) so the screens are not only empty states
{
  const { ctx } = await launch(engine, root, "main", { prefs: LOCALES.en, force: true });
  const p = await ctx.newPage();
  await p.goto(U("/tasks?tab=all"));
  await waitShell(p);
  await p.reload();
  await waitShell(p);
  await controlled(p);
  await step("V0", "seed profile data through real UI (3 tasks via quick add)", async () => {
    for (const t of [`${SEED_LABEL} one`, `${SEED_LABEL} two today`, `${SEED_LABEL} three !high`]) {
      await quickAdd(p, t);
      await sleep(400);
    }
    const db = await pollDb(p, (d) => d.tasks.length >= 3);
    return [db.tasks.length >= 3, { tasks: db.tasks.length }];
  });
  await ctx.close();
}

const scan = () => {
  const main = document.querySelector("#main-content");
  const clone = main.cloneNode(true);
  clone.querySelectorAll('[dir="ltr"], input, textarea, script, style, code, kbd, svg').forEach((n) => n.remove());
  // the digit-style switch in Settings labels its Latin choice with the sample "123" (settings-screen.tsx): a sample, not a number shown to the person
  clone.querySelectorAll("*").forEach((n) => { if (n.children.length === 0 && n.textContent.trim() === "123") n.remove(); });
  const text = clone.innerText ?? "";
  const latin = [...text.matchAll(/.{0,12}[0-9].{0,12}/g)].map((m) => m[0]).slice(0, 8);
  const persian = [...text.matchAll(/.{0,12}[۰-۹].{0,12}/g)].map((m) => m[0]).slice(0, 8);
  const de = document.documentElement;
  return { lang: de.lang, dir: de.dir, theme: de.getAttribute("data-theme"), latin, persian, scrollWidth: de.scrollWidth, clientWidth: de.clientWidth, bodyScroll: document.body.scrollWidth, mainLen: text.length };
};

for (const [locKey, prefs] of Object.entries(LOCALES)) {
  for (const [vpKey, viewport] of Object.entries(VIEWPORTS)) {
    for (const theme of ["light", "dark"]) {
      const tag = `${locKey}-${vpKey}-${theme}`;
      const { ctx, logs } = await launch(engine, root, "main", { prefs, theme, force: true, viewport, colorScheme: theme });
      const page = await ctx.newPage();
      for (const name of PAGES) {
        await step(`VIS-${tag}-${name}`, `${tag} ${name}: html lang/dir/theme, digits, ${vpKey === "phone" ? "no horizontal overflow, " : ""}screenshot`, async () => {
          await page.goto(U(`/${name}`));
          await waitShell(page);
          await page.waitForFunction(() => (document.querySelector("#main-content")?.innerText ?? "").length > 20, null, { timeout: 15000 });
          await sleep(700);
          const s = await page.evaluate(scan);
          const file = path.join(SHOTS, `${engine}-${tag}-${name}.png`);
          await page.screenshot({ path: file, fullPage: true });
          const fails = [];
          if (s.lang !== prefs.locale) fails.push(`lang=${s.lang}`);
          if (s.dir !== prefs.direction) fails.push(`dir=${s.dir}`);
          if (s.theme !== theme) fails.push(`data-theme=${s.theme}`);
          if (locKey === "fa" && s.latin.length) fails.push(`Latin digits in Persian: ${JSON.stringify(s.latin)}`);
          if (locKey === "en" && s.persian.length) fails.push(`Persian digits in English: ${JSON.stringify(s.persian)}`);
          if (vpKey === "phone" && (s.scrollWidth > s.clientWidth || s.bodyScroll > s.clientWidth)) fails.push(`horizontal overflow ${s.scrollWidth}>${s.clientWidth} (body ${s.bodyScroll})`);
          return [fails.length === 0, { fails, file, ...s, latin: undefined, persian: undefined }];
        });
        await step(`AX-${tag}-${name}`, `${tag} ${name}: axe-core critical violations (all listed; serious counted)`, async () => {
          const r = await new AxeBuilder({ page }).analyze();
          const crit = r.violations.filter((v) => v.impact === "critical").map((v) => ({ id: v.id, help: v.help, nodes: v.nodes.length, first: v.nodes[0]?.target?.join(" ") }));
          const serious = r.violations.filter((v) => v.impact === "serious").map((v) => v.id);
          return [crit.length === 0, { critical: crit, serious }];
        });
      }
      await step(`ERR-${tag}`, `${tag}: no page errors / hydration errors across the 13 screens`, async () => [realErrors(logs).length === 0 && hydration(logs).length === 0, { errors: realErrors(logs).slice(0, 5), hydration: hydration(logs) }]);
      await ctx.close();
    }
  }
}
finish("suite4", engine);
