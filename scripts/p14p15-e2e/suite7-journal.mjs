// P14/P15 round 2, suite 7, section JOURNAL (JR*): FREEFORM journal records on /personal/journal (features/journal/journal-records.tsx) served by
// repos/notes/journal-records.ts, plus the private-Journal opt-in of the command palette search (local-palette.tsx / repos/insights/search.ts).
// Rows: notesJournalRecords {id, day, rev, deleted, title, content}, notesJournalRevisions {id:`${id}:${rev}`, ref, rev, deleted, free:{...}}.
// Entity type of the outbox ops is "journalRecord"; a removal is op "delete" (a row that stays, deleted=true), history keeps every revision.
import { open, step, opsOf, tehranDay } from "./lib.mjs";

const TITLE = "Zephyr title";
const TITLE2 = "Zephyr title v2";
const WORD = "quokkaword";
const BODY = `first draft ${WORD} body`;
const BODY2 = `second draft ${WORD} edited narwhalterm`;

const latin = (t) => t.replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06F0)).replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660)); // the screens format digits by the digits preference (default Persian)
const recOf = (db, id) => db.notesJournalRecords.find((r) => r.id === id);
const histOf = (db, id) => db.notesJournalRevisions.filter((r) => r.ref === id).sort((a, b) => a.rev - b.rev);

/** Ctrl+K opens the palette; returns whether the shortcut itself did it (the header "Search" button is only a fallback to keep going). */
async function openPalette(page) {
  const dialog = page.locator("[data-command-palette]");
  await page.keyboard.press("Control+K");
  const viaShortcut = await dialog.waitFor({ timeout: 3000 }).then(() => true, () => false);
  if (!viaShortcut) {
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await dialog.waitFor({ timeout: 5000 });
  }
  return viaShortcut;
}
/** The content hits in the open palette (option text), after the debounce + the search settled. */
async function contentOptions(page, term) {
  const box = page.getByRole("combobox", { name: "Search pages" });
  await box.fill("");
  await box.fill(term);
  await page.waitForTimeout(1200); // 300 ms debounce + the local query
  await page.waitForFunction(() => !/Searching your Personal content/.test(document.body.innerText), null, { timeout: 10000 });
  return (await page.getByRole("option").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim()).filter((t) => t.toLowerCase().includes(term.toLowerCase()));
}

export default async function run(env) {
  const { page } = env;
  let id = null;
  await env.mark();

  await step("JR1", "create a freeform record (title + Markdown) in the Journal records panel: row rev 1 on today, not deleted, revision snapshot 1, exactly [journalRecord:create]", async () => {
    await open(page, "/journal");
    const toggle = page.getByRole("button", { name: "Journal and Mood records" });
    const closedBefore = (await toggle.getAttribute("aria-expanded")) === "false";
    await toggle.click();
    await page.getByRole("button", { name: "New Journal record for this day" }).click();
    const form = page.locator("form").filter({ hasText: "Create a separate private Journal record" });
    await form.getByLabel("Title").fill(TITLE);
    await form.getByLabel("Markdown content").fill(BODY);
    await form.getByRole("button", { name: "Create", exact: true }).click();
    const { db, o } = await env.delta((d) => d.notesJournalRecords.some((r) => r.title === TITLE));
    const r = db.notesJournalRecords.find((x) => x.title === TITLE);
    id = r?.id;
    const hist = histOf(db, id);
    await page.getByRole("heading", { level: 3 }).filter({ hasText: TITLE }).first().waitFor({ timeout: 10000 });
    return [
      closedBefore && !!r && r.rev === 1 && r.deleted === false && r.content === BODY && r.day === tehranDay() && hist.length === 1 && hist[0].id === `${id}:1` && hist[0].free.title === TITLE && hist[0].free.content === BODY && hist[0].deleted === false &&
        opsOf(o).join() === "journalRecord:create" && o[0][2] === id && o[0][4] === "pending",
      { row: r && { id: r.id, day: r.day, rev: r.rev, deleted: r.deleted }, history: hist.map((h) => h.id), outbox: o },
    ];
  });

  await step("JR2", "edit the record (title + body): row rev 2, snapshots 1 and 2, exactly [journalRecord:update@1]; the detail shows the new title", async () => {
    await page.getByRole("button", { name: "Edit this Journal record" }).click();
    await page.getByLabel("Title").last().fill(TITLE2);
    await page.getByLabel("Markdown content").last().fill(BODY2);
    await page.getByRole("button", { name: "Save", exact: true }).last().click();
    const { db, o } = await env.delta((d) => recOf(d, id)?.rev >= 2);
    const r = recOf(db, id);
    const hist = histOf(db, id);
    await page.getByRole("heading", { level: 3 }).filter({ hasText: TITLE2 }).first().waitFor({ timeout: 10000 });
    return [
      r.rev === 2 && r.title === TITLE2 && r.content === BODY2 && r.deleted === false && hist.length === 2 && hist[0].free.content === BODY && hist[1].free.content === BODY2 && hist[1].free.title === TITLE2 && opsOf(o).join() === "journalRecord:update@1" && o[0][2] === id,
      { rev: r.rev, title: r.title, history: hist.map((h) => h.id), outbox: o },
    ];
  });

  await step("JR3", "History: the detail lists Revision 1 (first draft) and Revision 2 (edited) in order; reading writes nothing", async () => {
    const items = page.locator("details").filter({ has: page.locator("summary", { hasText: /^Revision [\d۰-۹٠-٩]/ }) });
    await page.waitForFunction(() => [...document.querySelectorAll("details summary")].filter((s) => /^Revision [\d۰-۹٠-٩]/.test(s.textContent.trim())).length >= 2, null, { timeout: 10000 });
    const sums = (await items.locator("summary").allInnerTexts()).map((t) => latin(t).trim());
    const texts = await items.evaluateAll((els) => els.map((e) => e.textContent));
    const hasHeading = (await page.getByRole("heading", { name: "History", level: 4 }).count()) === 1;
    const { o } = await env.delta();
    return [hasHeading && sums.join() === "Revision 1,Revision 2" && texts[0].includes("first draft") && !texts[0].includes("narwhalterm") && texts[1].includes("narwhalterm") && o.length === 0, { sums, hasHeading, writes: o }];
  });

  await step("JR4", "Ctrl+K opens the palette; private Journal switch OFF: the record's word is NOT found; ON: found with its title; OFF again: not found", async () => {
    const viaShortcut = await openPalette(page);
    const sw = page.getByRole("switch", { name: "Include private Journal" });
    const offBefore = (await sw.getAttribute("aria-checked")) === "false";
    const hitsOff = await contentOptions(page, WORD);
    await sw.click();
    const onChecked = (await sw.getAttribute("aria-checked")) === "true";
    const hitsOn = await contentOptions(page, WORD);
    await sw.click();
    const hitsOff2 = await contentOptions(page, WORD);
    await page.keyboard.press("Escape"); // clears the text
    await page.keyboard.press("Escape"); // closes
    const { o } = await env.delta();
    return [
      viaShortcut && offBefore && hitsOff.length === 0 && onChecked && hitsOn.length === 1 && hitsOn[0].includes(TITLE2) && hitsOn[0].includes(WORD) && hitsOff2.length === 0 && o.length === 0,
      { viaShortcut, offBefore, hitsOff, hitsOn, hitsOff2, writes: o },
    ];
  });

  await step("JR5", "remove the record (confirm accepted): row stays with deleted=true rev 3, snapshot 3 deleted, exactly [journalRecord:delete@2]; detail says Removed", async () => {
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "Remove record" }).click();
    const { db, o } = await env.delta((d) => recOf(d, id)?.deleted === true);
    const r = recOf(db, id);
    const hist = histOf(db, id);
    await page.getByText("Removed", { exact: true }).waitFor({ timeout: 10000 });
    const editGone = (await page.getByRole("button", { name: "Edit this Journal record" }).count()) === 0;
    const removeGone = (await page.getByRole("button", { name: "Remove record" }).count()) === 0;
    return [
      r.rev === 3 && r.deleted === true && r.title === TITLE2 && r.content === BODY2 && hist.length === 3 && hist[2].deleted === true && hist[2].free.deleted === true && opsOf(o).join() === "journalRecord:delete@2" && o[0][2] === id && editGone && removeGone,
      { rev: r.rev, deleted: r.deleted, history: hist.map((h) => `${h.id}:${h.deleted}`), outbox: o, editGone, removeGone },
    ];
  });

  await step("JR6", "removed record leaves the default list and is shown under 'Show removed records'; its history keeps 3 revisions", async () => {
    await page.waitForTimeout(600); // let the invalidated default list refetch
    const inDefault = await page.getByRole("button", { name: new RegExp(`· ${TITLE2}$`) }).count();
    await page.getByLabel("Show removed records").click();
    const removedEntry = page.getByRole("button", { name: new RegExp(`· ${TITLE2}$`) });
    await removedEntry.waitFor({ timeout: 10000 });
    await removedEntry.click();
    await page.waitForFunction(() => [...document.querySelectorAll("details summary")].filter((s) => /^Revision [\d۰-۹٠-٩]/.test(s.textContent.trim())).length === 3, null, { timeout: 10000 });
    const { o } = await env.delta();
    return [inDefault === 0 && o.length === 0, { inDefaultList: inDefault, writes: o }];
  });

  await step("JR7", "after removal the word is NOT found by the palette even with the private Journal switch ON", async () => {
    await openPalette(page);
    await page.getByRole("switch", { name: "Include private Journal" }).click();
    const hits = await contentOptions(page, WORD);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    return [hits.length === 0, { hits }];
  });
}
