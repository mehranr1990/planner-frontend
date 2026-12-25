// P14/P15 round 2, suite 7, section NOTES (NT*): the notes screen (features/notes/notes-screen.tsx) on the local notes repository
// (repos/notes/notes-repo.ts). Rows: notesNotes {id, rev, note:{...}}, notesFolders {id, rev, folder:{...}}, notesRevisions {id:`${noteId}:${rev}`, note}.
// Findings baked into the checks (read from the sources):
//  - the screen has NO control that links a note to a task or a goal (the editor's draft is title/content/folderId only; taskId/goalId are only
//    settable through createNoteInTx seams such as the inbox converter). NT5 records that gap instead of faking a link;
//  - "Archive folder" is a DELETE that patches state ARCHIVED (op noteFolder:delete@rev), nothing cascades, and the screen lists ACTIVE folders only;
//  - "Archive" on a note is a DELETE that stores state DELETED (Backend notes.controller.ts:106-122, same as online); the screen's "Archived" filter lists
//    state ARCHIVED, which no screen action sets, so online too an archived note is in neither list (NT10 pins that shared behaviour).
import { open, step, opsOf } from "./lib.mjs";

const ALPHA = "Alpha note";
const LOOSE = "Loose note";
const FOLDER = "Projects";
const BODY = "alpha body text";

const latin = (t) => t.replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06F0)).replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660)); // the screens format digits by the digits preference (default Persian)
const noteOf = (db, title) => db.notesNotes.find((r) => r.note.title === title);
const folderOf = (db, title) => db.notesFolders.find((r) => r.folder.title === title);

async function newNote(page, title) {
  await page.getByLabel("Note title").fill(title);
  await page.getByRole("button", { name: "New note" }).click();
}
/** The folder editor is the second form of the list page (the first one is the new-note form). */
async function expect_(fn, timeout = 15000) {
  const end = Date.now() + timeout;
  for (;;) {
    try { return await fn(); } catch (e) { if (Date.now() > end) throw e; await new Promise((r) => setTimeout(r, 300)); }
  }
}
const folderForm = (page) => page.locator('[data-screen="notes"] form').last();

export default async function run(env) {
  const { page } = env;
  let alphaId = null;
  let looseId = null;
  let folderId = null;
  await env.mark();

  await step("NT1", "create two notes by title (New note): rows rev 1, ACTIVE, empty content, no folder/task/goal; exactly [note:create] each", async () => {
    await open(page, "/notes");
    await newNote(page, ALPHA);
    const a = await env.delta((d) => !!noteOf(d, ALPHA));
    await newNote(page, LOOSE);
    const b = await env.delta((d) => !!noteOf(d, LOOSE));
    const ra = noteOf(b.db, ALPHA);
    const rb = noteOf(b.db, LOOSE);
    alphaId = ra?.id;
    looseId = rb?.id;
    const fine = (r) => r && r.rev === 1 && r.note.revision === 1 && r.note.state === "ACTIVE" && r.note.content.content === "" && r.note.folderId === null && r.note.taskId === null && r.note.goalId === null;
    return [
      fine(ra) && fine(rb) && opsOf(a.o).join() === "note:create" && opsOf(b.o).join() === "note:create" && a.o[0][2] === alphaId && b.o[0][2] === looseId && a.o[0][4] === "pending",
      { alpha: ra && ra.note, outboxA: a.o, outboxB: b.o },
    ];
  });

  await step("NT2", "open the note from the list, type the body: autosave writes rev 2 (content, title kept), exactly [note:update@1], rev 1 kept in notesRevisions", async () => {
    await page.getByRole("link", { name: ALPHA }).click();
    await page.waitForURL(new RegExp(`/notes/${alphaId}`), { timeout: 10000 });
    await page.getByLabel("Markdown content").fill(BODY);
    const { db, o } = await env.delta((d) => d.notesNotes.find((r) => r.id === alphaId)?.rev >= 2, 12000);
    const r = db.notesNotes.find((x) => x.id === alphaId);
    const old = db.notesRevisions.filter((x) => x.noteId === alphaId);
    await page.getByRole("status").filter({ hasText: /Saved|Saving|Unsaved/ }).first().waitFor({ timeout: 5000 });
    return [
      r.rev === 2 && r.note.revision === 2 && r.note.content.content === BODY && r.note.title === ALPHA && opsOf(o).join() === "note:update@1" && old.length === 1 && old[0].id === `${alphaId}:1` && old[0].note.content.content === "" && old[0].note.current === false,
      { rev: r.rev, content: r.note.content.content, revisions: old.map((x) => x.id), outbox: o },
    ];
  });

  await step("NT3", "History panel lists revisions 1 and 2 with their title and content; opening it writes nothing", async () => {
    await page.getByRole("button", { name: "History", exact: true }).click();
    const items = page.locator("details").filter({ has: page.locator("summary", { hasText: /^Revision [\d۰-۹٠-٩]/ }) });
    await items.first().waitFor({ timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll("details").length >= 2, null, { timeout: 10000 });
    const sums = (await items.locator("summary").allInnerTexts()).map(latin);
    const texts = await items.evaluateAll((els) => els.map((e) => e.textContent));
    const { o } = await env.delta();
    return [
      sums.length === 2 && sums[0].trim() === `Revision 1 · ${ALPHA}` && sums[1].trim() === `Revision 2 · ${ALPHA}` && !texts[0].includes(BODY) && texts[1].includes(BODY) && o.length === 0,
      { sums, writes: o },
    ];
  });

  await step("NT4", "create a folder (folder editor, Save): notesFolders row rev 1 ACTIVE, no parent; exactly [noteFolder:create]; note rows untouched", async () => {
    await open(page, "/notes");
    const fe = folderForm(page);
    // Firefox can fill before React has hydrated the form (the value is then dropped and Save stays disabled): re-fill until the controlled state took it.
    const save = fe.getByRole("button", { name: "Save", exact: true });
    await expect_(async () => {
      await fe.getByRole("textbox").fill(FOLDER);
      if (await save.isDisabled()) throw new Error("Save still disabled after fill");
    });
    await save.click();
    const { db, o } = await env.delta((d) => !!folderOf(d, FOLDER));
    const f = folderOf(db, FOLDER);
    folderId = f?.id;
    return [
      !!f && f.rev === 1 && f.folder.revision === 1 && f.folder.state === "ACTIVE" && f.folder.parentId === null && opsOf(o).join() === "noteFolder:create" && o[0][2] === f.id && noteOf(db, ALPHA).rev === 2,
      { folder: f && f.folder, outbox: o },
    ];
  });

  await step("NT5", "GAP: the note editor has no task/goal link control (nothing to drive); saved notes keep taskId/goalId null", async () => {
    await open(page, `/notes/${alphaId}`);
    await page.getByLabel("Note title").waitFor({ timeout: 10000 });
    const screen = page.locator('[data-screen="notes"]');
    const labelled = await screen.getByLabel(/task|goal/i).count();
    const buttons = await screen.getByRole("button", { name: /task|goal|link/i }).count();
    const db = await env.delta().then((x) => x.db);
    const r = noteOf(db, ALPHA);
    return [labelled === 0 && buttons === 0 && r.note.taskId === null && r.note.goalId === null, { labelled, buttons, taskId: r.note.taskId, goalId: r.note.goalId }];
  });

  await step("NT6", "move the note into the folder (editor Folder select): autosave rev 3 with folderId, exactly [note:update@2], 2 old revisions kept", async () => {
    await page.getByRole("combobox", { name: "Folder", exact: true }).first().click();
    await page.getByRole("option", { name: FOLDER }).click();
    const { db, o } = await env.delta((d) => d.notesNotes.find((r) => r.id === alphaId)?.rev >= 3, 12000);
    const r = db.notesNotes.find((x) => x.id === alphaId);
    const old = db.notesRevisions.filter((x) => x.noteId === alphaId).map((x) => x.id).sort();
    return [r.rev === 3 && r.note.folderId === folderId && r.note.content.content === BODY && r.note.state === "ACTIVE" && opsOf(o).join() === "note:update@2" && o[0][2] === alphaId && old.join() === `${alphaId}:1,${alphaId}:2`, { rev: r.rev, folderId: r.note.folderId, old, outbox: o }];
  });

  await step("NT7", "archive the folder (confirm accepted): folder row rev 2 ARCHIVED, exactly [noteFolder:delete@1]; the note keeps its folderId, stays ACTIVE and gets NO op", async () => {
    await open(page, "/notes");
    const fe = folderForm(page);
    await fe.getByRole("combobox").first().click();
    await page.getByRole("option", { name: FOLDER }).click();
    page.once("dialog", (d) => d.accept());
    await fe.getByRole("button", { name: "Archive folder" }).click();
    const { db, o } = await env.delta((d) => folderOf(d, FOLDER)?.folder.state === "ARCHIVED");
    const f = folderOf(db, FOLDER);
    const n = noteOf(db, ALPHA);
    return [
      f.rev === 2 && f.folder.revision === 2 && f.folder.state === "ARCHIVED" && opsOf(o).join() === "noteFolder:delete@1" && o[0][2] === folderId && n.rev === 3 && n.note.folderId === folderId && n.note.state === "ACTIVE",
      { folder: f.folder, note: { rev: n.rev, folderId: n.note.folderId, state: n.note.state }, outbox: o },
    ];
  });

  await step("NT8", "archived folder is shown honestly in the list page: no longer offered as a folder (filter or editor), its note is still listed as an ACTIVE note", async () => {
    await open(page, "/notes");
    await page.getByRole("link", { name: ALPHA }).waitFor({ timeout: 10000 });
    const looseListed = await page.getByRole("link", { name: LOOSE }).count(); // read before a popover makes the page aria-hidden
    await page.getByRole("combobox", { name: "Folder", exact: true }).first().click();
    const filterOptions = (await page.getByRole("option").allInnerTexts()).map((t) => t.trim());
    await page.keyboard.press("Escape");
    await page.getByRole("combobox", { name: "Folder", exact: true }).last().click();
    const editorOptions = (await page.getByRole("option").allInnerTexts()).map((t) => t.trim());
    await page.keyboard.press("Escape");
    const { o } = await env.delta();
    return [
      !filterOptions.includes(FOLDER) && !editorOptions.includes(FOLDER) && filterOptions.includes("All notes") && editorOptions.includes("New folder") && looseListed === 1 && o.length === 0,
      { filterOptions, editorOptions, looseListed, writes: o },
    ];
  });

  await step("NT9", "the archived folder's note is not mislabelled: its editor Folder control does not claim 'Unfiled notes', and the 'Archived' state filter does not list it", async () => {
    await open(page, `/notes/${alphaId}`);
    await page.getByLabel("Note title").waitFor({ timeout: 10000 });
    const trigger = (await page.getByRole("combobox", { name: "Folder", exact: true }).first().innerText()).trim();
    await open(page, "/notes");
    await page.getByRole("combobox", { name: "State", exact: true }).click();
    await page.getByRole("option", { name: "Archived" }).click();
    await page.getByText("No matching notes").waitFor({ timeout: 10000 });
    const listed = await page.getByRole("link", { name: ALPHA }).count();
    const { o } = await env.delta();
    return [trigger !== "Unfiled notes" && listed === 0 && o.length === 0, { folderControlText: trigger, listedUnderArchived: listed, writes: o }];
  });

  await step("NT10", "archive a note (confirm accepted): stored DELETED rev 2, exactly [note:delete@1], exactly like the Backend (notes.controller.ts:106-122 DELETE patches state DELETED; the screen's removeById); the note leaves the Active list and, as online, the 'Archived' filter (state ARCHIVED, which no screen action sets) does not list it", async () => {
    await open(page, `/notes/${looseId}`);
    await page.getByLabel("Note title").waitFor({ timeout: 10000 });
    let confirmText = null;
    page.once("dialog", (d) => { confirmText = d.message(); d.accept(); });
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    const { db, o } = await env.delta((d) => d.notesNotes.find((r) => r.id === looseId)?.note.state !== "ACTIVE");
    const r = db.notesNotes.find((x) => x.id === looseId);
    await open(page, "/notes");
    await page.getByRole("link", { name: ALPHA }).waitFor({ timeout: 10000 });
    const inActive = await page.getByRole("link", { name: LOOSE }).count();
    await page.getByRole("combobox", { name: "State", exact: true }).click();
    await page.getByRole("option", { name: "Archived" }).click();
    await page.getByText("No matching notes").waitFor({ timeout: 10000 });
    const shownArchived = await page.getByRole("link", { name: LOOSE }).count();
    return [
      confirmText === "Archive this note? It leaves the active notes list." && r.rev === 2 && r.note.revision === 2 && r.note.state === "DELETED" && opsOf(o).join() === "note:delete@1" && o[0][2] === looseId && inActive === 0 && shownArchived === 0,
      { confirmText, storedState: r.note.state, rev: r.rev, outbox: o, shownInActiveList: inActive, shownUnderArchivedFilter: shownArchived },
    ];
  });
}
