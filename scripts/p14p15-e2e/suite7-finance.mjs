// P14/P15 round 2, suite 7, section "finance": the Finance management panel and the Ledger panel on /personal/finance, offline.
// Everything is created through the REAL UI (finance-management.tsx = the catalog forms, finance-ledger.tsx = transfer / expense-from-capture composers,
// served by src/local/repos/finance/gap-*.ts). Assertions read raw IndexedDB: the ROW and the EXACT outbox tuples since env.mark().
//
// Where things live (verified in source):
//  - Button "Accounts, budgets and ledger" (aria-expanded) opens the card; its kind buttons are Accounts / Categories / Budgets / Savings Goals;
//    each shows "New item" form (section.bg-raised > form) with RuntimeField labels (a <label> that WRAPS its control).
//  - The Ledger panel (same card) has buttons "Record an internal transfer" and "Record expense from Capture" that open `form.bg-raised`,
//    whose submit goes through window.confirm (accepted by a dialog handler below).
//  - The expense-from-capture form is NOT the keypad expense-sheet (that one has no account / capture): it is the ledger composer.
// Money (default prefs: toman, gregorian, latn): typing T Toman stores T*10 Rial, IRR scale 2 => "T0.00"; non-IRR codes are typed as-is.
import { open, readDb, tehranDay, waitText, enDigits, bodyText, step } from "./lib.mjs";

const NAMES = { accounts: "Accounts", categories: "Categories", budgets: "Budgets", savings: "Savings Goals" };
const units = (s) => BigInt(String(s).replace(".", "")); // "-50000.00" -> -5000000n (every amount used here is scale 2)
const sig = (o) => JSON.stringify(o.map((x) => [x[0], x[1], x[2], x[3], x[4]]).sort());
const want = (list) => JSON.stringify(list.map((x) => [x[0], x[1], x[2], x[3] ?? null, "pending"]).sort());
/** Balance of an account derived from the raw rows only (plain IRR expense rows with accountId + ledger postings): independent of the app's own sum. */
const balance = (db, id) => {
  let s = 0n;
  for (const r of db.financeTransactions) if (r.accountId === id) s += r.kind === "income" ? units(r.amountRial) : -units(r.amountRial);
  for (const l of db.financeLedger) for (const p of l.postings) if (p.accountId === id) s += units(p.amount);
  return s;
};
const addDays = (day, n) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

export default async function run(env) {
  const { page } = env;
  // window.confirm guards the transfer and the capture expense ("Record this internal account transfer...?"): accept it, like the person would.
  const dialogs = [];
  const onDialog = (d) => {
    dialogs.push(d.message());
    d.accept().catch(() => {});
  };
  page.on("dialog", onDialog);

  // The Balance / Progress lines are siblings AFTER the form, inside the same section.
  const editorSection = () => page.locator("section.bg-raised:has(> form)").first();
  const editor = () => page.locator("section.bg-raised > form").first(); // CatalogEditor (the composer form has class bg-raised itself, no section parent)
  const composer = () => page.locator("form.bg-raised").first(); // LedgerComposer
  // RuntimeField = <label>text<control/></label>: select the label by its leading text, then the control inside it.
  const field = (scope, re) => scope.locator("label").filter({ hasText: re }).first();
  const pick = async (scope, re, option) => {
    await field(scope, re).getByRole("combobox").click();
    await page.getByRole("option", { name: option, exact: typeof option === "string" && option.length <= 4 ? true : false }).first().click();
  };
  async function mgmt(kind) {
    await open(page, "/finance");
    const toggle = page.getByRole("button", { name: "Accounts, budgets and ledger" });
    await toggle.waitFor({ timeout: 15000 });
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await page.getByRole("button", { name: NAMES[kind], exact: true }).click();
    await editor().waitFor({ timeout: 15000 });
  }
  async function createAccount(name, currency) {
    await mgmt("accounts");
    const ed = editor();
    await field(ed, /^Name/).locator("input").fill(name);
    if (currency !== "IRR") await pick(ed, /^Account currency/, currency);
    await env.mark();
    await ed.getByRole("button", { name: "Save", exact: true }).click();
    return env.delta((d) => d.financeAccounts.some((r) => r.name === name));
  }
  async function captureToInbox(text) {
    await open(page, "/inbox");
    await page.getByLabel("Capture to inbox").fill(text);
    await env.mark();
    await page.getByRole("button", { name: "Capture", exact: true }).click();
    return env.delta((d) => d.captureInbox.some((r) => r.text === text));
  }
  async function openLedger(buttonName) {
    await open(page, "/finance");
    const toggle = page.getByRole("button", { name: "Accounts, budgets and ledger" });
    await toggle.waitFor({ timeout: 15000 });
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await page.getByRole("button", { name: buttonName, exact: true }).click();
    await composer().waitFor({ timeout: 15000 });
  }

  const A = "FIN-Acct-A";
  const B = "FIN-Acct-B";
  const U1 = "FIN-Acct-USD";
  const CAT = "FIN-Gadgets";
  const ids = {};

  // ------------------------------------------------------------------ ACCOUNTS
  await step("FIN1", "account A (IRR): row rev 1, scale 2, not archived + exactly [finance-account:create]; panel shows Balance 0", async () => {
    const { db, o } = await createAccount(A, "IRR");
    const r = db.financeAccounts.find((x) => x.name === A);
    ids.A = r?.id;
    await waitText(page, /Balance · /);
    const ui = enDigits(await editorSection().innerText());
    return [
      !!r && r.currency === "IRR" && r.scale === 2 && r.archived === false && r.rev === 1 && db.financeAccounts.filter((x) => x.name === A).length === 1 && sig(o) === want([["finance-account", "create", r.id, null]]) && /Balance · 0\b/.test(ui),
      { row: r, outbox: o, balanceLine: ui.match(/Balance · [^\n]*/)?.[0] },
    ];
  });
  await step("FIN2", "account B (IRR, the transfer target): row + exactly [finance-account:create]", async () => {
    const { db, o } = await createAccount(B, "IRR");
    const r = db.financeAccounts.find((x) => x.name === B);
    ids.B = r?.id;
    return [!!r && r.currency === "IRR" && r.scale === 2 && r.rev === 1 && r.id !== ids.A && sig(o) === want([["finance-account", "create", r.id, null]]), { row: r, outbox: o }];
  });
  await step("FIN3", "account in another currency (USD picked in the currency select): row currency USD scale 2 + exactly [finance-account:create]", async () => {
    const { db, o } = await createAccount(U1, "USD");
    const r = db.financeAccounts.find((x) => x.name === U1);
    ids.U = r?.id;
    return [!!r && r.currency === "USD" && r.scale === 2 && r.rev === 1 && sig(o) === want([["finance-account", "create", r.id, null]]), { row: r, outbox: o }];
  });

  // ------------------------------------------------------------------ CATEGORY
  await step("FIN4", "expense category (display order 3): row kind EXPENSE position 3 rev 1 + exactly [finance-category:create]", async () => {
    await mgmt("categories");
    const ed = editor();
    await field(ed, /^Name/).locator("input").fill(CAT);
    const kindText = await field(ed, /^Category/).getByRole("combobox").innerText(); // default kind
    await field(ed, /^Display order/).locator("input").fill("3");
    await env.mark();
    await ed.getByRole("button", { name: "Save", exact: true }).click();
    const { db, o } = await env.delta((d) => d.financeCategories.some((r) => r.name === CAT));
    const r = db.financeCategories.find((x) => x.name === CAT);
    ids.cat = r?.id;
    return [!!r && r.kind === "EXPENSE" && r.position === 3 && r.archived === false && r.rev === 1 && /Expense/.test(kindText) && sig(o) === want([["finance-category", "create", r.id, null]]), { kindShown: kindText, row: r, outbox: o }];
  });

  // ------------------------------------------------------------------ BUDGET (+ one period)
  await step("FIN5", "category budget (limit 100000 Toman, Weekly, category FIN-Gadgets): row exact + exactly [finance-budget:create]", async () => {
    await mgmt("budgets");
    const ed = editor();
    await field(ed, /^Name/).locator("input").fill("FIN-Budget");
    await field(ed, /^Budget limit/).locator("input").fill("100000");
    await pick(ed, /^Budget period/, "Weekly");
    await pick(ed, /^Category/, CAT);
    await env.mark();
    await ed.getByRole("button", { name: "Save", exact: true }).click();
    const { db, o } = await env.delta((d) => d.financeBudgetDefs.some((r) => r.name === "FIN-Budget"));
    const r = db.financeBudgetDefs.find((x) => x.name === "FIN-Budget");
    ids.budget = r?.id;
    // timezone = the planner zone (not asserted to a literal: it is whatever getPlannerTimeZone() returns), budget calendar is the Jalali default of the local planner prefs (first day Saturday = 6).
    return [
      !!r && r.currency === "IRR" && r.scale === 2 && r.limit === "1000000.00" && r.categoryId === ids.cat && r.period === "WEEKLY" && r.calendar === "JALALI" && r.firstDayOfWeek === 6 && r.archived === false && r.rev === 1 && typeof r.timezone === "string" && r.timezone.length > 0 && sig(o) === want([["finance-budget", "create", r.id, null]]),
      { row: r, outbox: o },
    ];
  });
  await step("FIN6", "budget period from the saved budget (Create period button): row copies the budget terms, a 7-day window around today + exactly [finance-budget-period:create]", async () => {
    // the editor of the just-saved budget is still on screen (onSaved selects it)
    await page.getByRole("button", { name: "Create period using saved budget calendar" }).click();
    const { db, o } = await env.delta((d) => d.financeBudgetPeriods.some((r) => r.budgetId === ids.budget));
    const r = db.financeBudgetPeriods.find((x) => x.budgetId === ids.budget);
    const today = tehranDay();
    return [
      !!r && r.limit === "1000000.00" && r.categoryId === ids.cat && r.currency === "IRR" && r.startDate <= today && today < r.endDate && r.endDate === addDays(r.startDate, 7) && r.rev === 1 && sig(o) === want([["finance-budget-period", "create", r.id, null]]),
      { row: r && { startDate: r.startDate, endDate: r.endDate, limit: r.limit, categoryId: r.categoryId }, today, outbox: o },
    ];
  });

  // ------------------------------------------------------------------ SAVINGS GOAL (manual)
  await step("FIN7", "savings goal, manual mode (target 5000, recorded 2000 Toman): row + first version row + exactly [finance-savings-goal:create]; panel shows 40% progress", async () => {
    await mgmt("savings");
    const ed = editor();
    await field(ed, /^Name/).locator("input").fill("FIN-Savings");
    await field(ed, /^Savings target/).locator("input").fill("5000");
    const modeText = await field(ed, /^Savings progress source/).getByRole("combobox").innerText();
    await field(ed, /^Recorded amount/).locator("input").fill("2000");
    await env.mark();
    await ed.getByRole("button", { name: "Save", exact: true }).click();
    const { db, o } = await env.delta((d) => d.financeSavings.some((r) => r.name === "FIN-Savings") && d.financeSavingsVersions.length >= 1);
    const r = db.financeSavings.find((x) => x.name === "FIN-Savings");
    const v = db.financeSavingsVersions.filter((x) => x.goalId === r?.id);
    await waitText(page, /Progress · /);
    const ui = enDigits(await editorSection().innerText()).replace(/[,٬]/g, "");
    return [
      !!r && r.mode === "MANUAL" && r.accountId === null && r.currency === "IRR" && r.target === "50000.00" && r.manualAmount === "20000.00" && r.archived === false && r.rev === 1 &&
        /Manual amount/.test(modeText) && v.length === 1 && v[0].id === r.revisionId && v[0].rev === 1 && v[0].target === "50000.00" && sig(o) === want([["finance-savings-goal", "create", r.id, null]]) && /Progress · 2000 Toman · 40\.00%/.test(ui),
      { row: r, versions: v.length, outbox: o, progressLine: ui.match(/Progress · [^\n]*/)?.[0] },
    ];
  });

  // ------------------------------------------------------------------ TRANSFER A -> B
  let transferId = null;
  await step("FIN8", "internal transfer A -> B 5000 Toman: one TRANSFER ledger row (out -50000.00 on A, in +50000.00 on B) + exactly [finance-ledger-entry:create]; confirm dialog shown", async () => {
    await openLedger("Record an internal transfer");
    const f = composer();
    await pick(f, /^Source account/, `${A} · IRR`);
    await pick(f, /^Destination account/, `${B} · IRR`);
    await field(f, /^Amount/).locator("input").fill("5000");
    const before = dialogs.length;
    await env.mark();
    await f.getByRole("button", { name: "Save", exact: true }).click();
    const { db, o } = await env.delta((d) => d.financeLedger.some((r) => r.type === "TRANSFER"));
    const r = db.financeLedger.find((x) => x.type === "TRANSFER");
    transferId = r?.id;
    const out = r?.postings.find((p) => p.role === "TRANSFER_OUT");
    const inn = r?.postings.find((p) => p.role === "TRANSFER_IN");
    return [
      db.financeLedger.length === 1 && !!r && r.postings.length === 2 && out?.accountId === ids.A && out.amount === "-50000.00" && out.currency === "IRR" && inn?.accountId === ids.B && inn.amount === "50000.00" &&
        r.exchangeRate === null && r.sourceCaptureId === null && r.note === null && r.localDate === tehranDay() && r.rev === 1 && dialogs.length === before + 1 && /transfer/i.test(dialogs[dialogs.length - 1]) &&
        sig(o) === want([["finance-ledger-entry", "create", r.id, null]]) && balance(db, ids.A) === -5000000n && balance(db, ids.B) === 5000000n,
      { row: r, outbox: o, balanceA: String(balance(db, ids.A)), balanceB: String(balance(db, ids.B)) },
    ];
  });
  await step("FIN9", "transfer balance effects on screen: account A shows -5000 Toman, account B +5000 Toman (Accounts editor 'Balance'); the ledger lists it as 'Internal transfer'", async () => {
    await mgmt("accounts");
    const shown = {};
    for (const [k, n] of [["A", A], ["B", B]]) {
      await page.getByRole("combobox", { name: "Accounts", exact: true }).click();
      await page.getByRole("option", { name: n, exact: true }).click();
      await page.waitForFunction((x) => [...document.querySelectorAll("section input")].some((i) => i.value === x) && /Balance · /.test(document.body.innerText), n, { timeout: 10000 });
      shown[k] = enDigits(await editorSection().innerText()).replace(/[,٬]/g, "").match(/Balance · [^\n]*/)?.[0];
    }
    const text = await bodyText(page);
    return [/Balance ·[^\n0-9]*5000 Toman/.test(shown.A) && /[-−]/.test(shown.A) && /Balance ·[^\n0-9]*5000 Toman/.test(shown.B) && !/[-−]/.test(shown.B) && /Internal transfer/.test(text), { shown, ledgerHasTransfer: /Internal transfer/.test(text) }];
  });

  // ------------------------------------------------------------------ EXPENSE FROM A CAPTURE
  const CAP1 = "FIN-cap-lunch zzq1";
  const CAP2 = "FIN-cap-usd zzq2";
  let cap1 = null;
  let cap2 = null;
  await step("FIN10", "two captures through /inbox 'Capture to inbox': captureInbox row untriaged rev 1 + exactly [inboxItem:create] (precondition of the expense-from-capture sheet)", async () => {
    const { db, o } = await captureToInbox(CAP1);
    const r = db.captureInbox.find((x) => x.text === CAP1);
    cap1 = r?.id;
    // the second capture (used by FIN12/FIN13) is created the same way; it also proves the first one is not disturbed
    const second = await captureToInbox(CAP2);
    const r2 = second.db.captureInbox.find((x) => x.text === CAP2);
    cap2 = r2?.id;
    return [!!r && r.state === "untriaged" && r.rev === 1 && sig(o) === want([["inboxItem", "create", r.id, null]]) && !!r2 && r2.state === "untriaged" && r2.rev === 1 && sig(second.o) === want([["inboxItem", "create", r2.id, null]]), { row: r, outbox: o, second: second.o }];
  });
  await step("FIN11", "expense from capture on IRR account A (1500 Toman, category FIN-Gadgets): expense row (accountId, categoryId, sourceCaptureId, 15000.00) + capture processed rev 2, SAME transaction: exactly {finance-transaction:create, inboxItem:update@1}", async () => {
    await openLedger("Record expense from Capture");
    const f = composer();
    await pick(f, /^Source account/, `${A} · IRR`);
    await pick(f, /^Capture/, CAP1);
    await pick(f, /^Category/, CAT);
    await field(f, /^Amount/).locator("input").fill("1500");
    await env.mark();
    await f.getByRole("button", { name: "Save", exact: true }).click();
    const { db, o } = await env.delta((d) => d.financeTransactions.some((r) => r.sourceCaptureId === cap1) && d.captureInbox.find((r) => r.id === cap1)?.state === "processed");
    const tx = db.financeTransactions.find((x) => x.sourceCaptureId === cap1);
    const cap = db.captureInbox.find((x) => x.id === cap1);
    return [
      !!tx && tx.kind === "expense" && tx.amountRial === "15000.00" && tx.amountToman === 1500 && tx.accountId === ids.A && tx.categoryId === ids.cat && tx.title === CAP1 && tx.day === tehranDay() && tx.rev === 1 && db.financeTransactions.filter((x) => x.sourceCaptureId === cap1).length === 1 &&
        cap?.state === "processed" && cap.rev === 2 && cap.destinationId === tx.id && cap.text === CAP1 &&
        sig(o) === want([["finance-transaction", "create", tx.id, null], ["inboxItem", "update", cap1, 1]]) && balance(db, ids.A) === -6500000n && balance(db, ids.B) === 5000000n,
      { tx, capture: cap, outbox: o, balanceA: String(balance(db, ids.A)) },
    ];
  });
  await step("FIN12", "a processed capture is no longer offered by the expense-from-capture composer (the untriaged one is), and it has exactly one expense row", async () => {
    await openLedger("Record expense from Capture");
    const f = composer();
    await field(f, /^Capture/).getByRole("combobox").click();
    await page.getByRole("option", { name: CAP2 }).waitFor({ timeout: 10000 }); // the list has loaded (CAP2 is still in the inbox)
    const n = await page.getByRole("option", { name: CAP1 }).count();
    await page.keyboard.press("Escape");
    const db = await readDb(page);
    return [n === 0 && db.financeTransactions.filter((x) => x.sourceCaptureId === cap1).length === 1, { optionsWithText: n }];
  });
  await step("FIN13", "expense from capture on a USD account (12.50): ledger EXPENSE row (posting -12.50 on the USD account, sourceCaptureId) + capture processed, exactly {finance-ledger-entry:create, inboxItem:update@1}", async () => {
    await openLedger("Record expense from Capture");
    const f = composer();
    await pick(f, /^Source account/, `${U1} · USD`);
    await pick(f, /^Capture/, CAP2);
    await field(f, /^Amount/).locator("input").fill("12.50");
    await env.mark();
    await f.getByRole("button", { name: "Save", exact: true }).click();
    const { db, o } = await env.delta((d) => d.financeLedger.some((r) => r.sourceCaptureId === cap2) && d.captureInbox.find((r) => r.id === cap2)?.state === "processed");
    const r = db.financeLedger.find((x) => x.sourceCaptureId === cap2);
    const cap = db.captureInbox.find((x) => x.id === cap2);
    const p = r?.postings[0];
    return [
      !!cap2 && !!r && r.type === "EXPENSE" && r.postings.length === 1 && p.accountId === ids.U && p.currency === "USD" && p.scale === 2 && p.amount === "-12.50" && p.role === "EXPENSE" && p.categoryId === null && r.note === CAP2 && r.localDate === tehranDay() && r.rev === 1 &&
        cap?.state === "processed" && cap.rev === 2 && cap.destinationId === r.id && sig(o) === want([["finance-ledger-entry", "create", r.id, null], ["inboxItem", "update", cap2, 1]]) && balance(db, ids.U) === -1250n,
      { row: r, capture: cap, outbox: o },
    ];
  });
  await step("FIN14", "no other writes leaked: the three accounts, category, budget, period, goal each exist exactly once and ledger holds exactly {transfer, usd expense}", async () => {
    const db = await readDb(page);
    const once = (rows, name) => rows.filter((x) => x.name === name).length === 1;
    return [
      once(db.financeAccounts, A) && once(db.financeAccounts, B) && once(db.financeAccounts, U1) && once(db.financeCategories, CAT) && once(db.financeBudgetDefs, "FIN-Budget") && once(db.financeSavings, "FIN-Savings") &&
        db.financeBudgetPeriods.filter((x) => x.budgetId === ids.budget).length === 1 && db.financeLedger.length === 2 && db.financeLedger.some((x) => x.id === transferId),
      { accounts: db.financeAccounts.length, ledger: db.financeLedger.map((x) => x.type) },
    ];
  });

  page.off("dialog", onDialog);
}
