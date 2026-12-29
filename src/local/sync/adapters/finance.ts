/*
 * FINANCE_ACCOUNT, _CATEGORY, _TRANSACTION, _BUDGET, _BUDGET_PERIOD, _BILL and _SAVINGS_GOAL.
 *
 * Money is append-only. The NEW entry of a chain owns the command (reversal -> REVERSE, replacement -> CORRECT,
 * restored -> RESTORE, bill payment -> BILL_PAY): the server answers with that entry, never with the one acted on.
 * Two devices doing the same thing meet in one record (`localIdOf`). Across devices: a correction survives a delete.
 *
 * A bill payment made here is a local entry plus a mark that links to it: the entry is sent ONLY as BILL_PAY, under its
 * own id. When the server already holds another payment of that occurrence, this device's unsent one is dropped
 * (`dropOwnPayment`). A mark without an entry (paid before entries were recorded) is never sent: posting it would add
 * an expense the person may already have typed by hand.
 *
 * Not carried: transaction `sourceCaptureId` (upload) and `idem`, server posting ids, `createdAt` of rows made here,
 * earlier savings-goal versions, the legacy `financeBudgets` table.
 */
import { repeatFromApi, repeatToApi } from "@/data/api/api-reminders-repository";
import { FINANCE_CATEGORIES } from "@/data/domain";
import type { Bill } from "@/data/personal-services";
import { instantAtTime } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { LocalDb } from "../../db";
import { derivedUuid } from "../../backup/codec";
import { commitFinance } from "../../repos/finance/atomic";
import { billOccurrences } from "../../repos/finance/bills-core";
import { expenseCategoryIds } from "../../repos/finance/ledger-core";
import { currencyScale, fromUnits, IRR_SCALE, toUnits, unitsToToman } from "../../repos/finance/money";
import {
  TABLES,
  type AccountRow,
  type BillPaymentRow,
  type BillRow,
  type BillVersionRow,
  type BudgetDefRow,
  type BudgetPeriodRow,
  type CategoryRow,
  type LedgerRow,
  type PostingRole,
  type SavingsRow,
  type SavingsVersionRow,
  type TransactionRow,
  type TxHistoryRow,
} from "../../repos/finance/rows";
import { joinKey } from "../ctx";
import type { RecordKind } from "./client-record";
import { agreedOnly, known, ownStamp, say, spoken } from "./client-record-b";
import { blankRecord } from "../records";
import { same } from "../merge";
import { idsTable, opsTable, recordsTable } from "../tables";
import type { AdapterCtx, AnyAdapter, Command, EntityAdapter, Ref } from "../types";
import { fromCapture } from "./capture-expense";
import { changed } from "./goals";

const TX = "FINANCE_TRANSACTION";
const ACCOUNT = "FINANCE_ACCOUNT";
const CATEGORY = "FINANCE_CATEGORY";
const BUDGET = "FINANCE_BUDGET";
const PERIOD = "FINANCE_BUDGET_PERIOD";
const BILL = "FINANCE_BILL";
const SAVINGS = "FINANCE_SAVINGS_GOAL";

/** A required record that does not exist yet (`prepare` creates it): nothing is sent until then. */
const PENDING = "pending";

const table = <T>(db: LocalDb, name: string) => db.table<T, string>(name);
const accounts = (db: LocalDb) => table<AccountRow>(db, TABLES.accounts);
const categories = (db: LocalDb) => table<CategoryRow>(db, TABLES.categories);
const budgets = (db: LocalDb) => table<BudgetDefRow>(db, TABLES.budgetDefs);
const periods = (db: LocalDb) => table<BudgetPeriodRow>(db, TABLES.budgetPeriods);
const bills = (db: LocalDb) => table<BillRow & BillExtras>(db, TABLES.bills);
const billVersions = (db: LocalDb) => table<BillVersionRow>(db, TABLES.billVersions);
const payments = (db: LocalDb) => table<BillPaymentRow>(db, TABLES.billPayments);
const savings = (db: LocalDb) => table<SavingsRow>(db, TABLES.savings);
const savingsVersions = (db: LocalDb) => table<SavingsVersionRow>(db, TABLES.savingsVersions);
const plain = (db: LocalDb) => table<TransactionRow>(db, TABLES.transactions);
const history = (db: LocalDb) => table<TxHistoryRow>(db, TABLES.history);
const ledger = (db: LocalDb) => table<LedgerEntry>(db, TABLES.ledger);

/** Server-only facts about a bill, kept beside the local row. */
type BillExtras = { accountId?: string; categoryId?: string; timezone?: string };
/** A ledger row that was reversed online keeps the chain marks (its postings still net to zero). */
type LedgerEntry = LedgerRow & Partial<Pick<TxHistoryRow, "effect" | "state" | "originalId" | "replacesId" | "reversalId" | "replacementId">> & { restoredFromId?: string };

const listKeys = async (ctx: AdapterCtx, name: string) => (await ctx.db.table(name).toCollection().primaryKeys()) as string[];
const money = (value: string, currency: string) => fromUnits(toUnits(value, currencyScale(currency)), currencyScale(currency));
const sid = async (ctx: AdapterCtx, type: string, localId: string | null | undefined) => (localId ? ctx.serverId(type, localId) : null);
const lid = async (ctx: AdapterCtx, type: string, serverId: string | null | undefined) => (serverId ? ctx.localId(type, serverId) : undefined);
const recordOf = (ctx: AdapterCtx, type: string, localId: string) => recordsTable(ctx.db).where("localKey").equals(joinKey(type, localId)).first();

/*
 * The screens pick "the first" account, month budget and savings goal by creation time, which the server sets anew:
 * the oldest of them here is created there first, so both devices keep picking the same one.
 */
async function oldestFirst(ctx: AdapterCtx, type: string, localId: string, rows: { id: string; createdAt: number; archived: boolean }[]): Promise<Ref[]> {
  const [oldest] = rows.filter((row) => !row.archived).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  return oldest && oldest.id !== localId && !(await ctx.rev(type, localId)) ? [{ type, localId: oldest.id }] : [];
}

// ── accounts and categories ────────────────────────────────────────────────────────────────────────────────────

type AccountFields = { name: string; currency: string; archived: boolean };

/** The entries that must be on the server before this account or category may be archived there. */
async function entriesUsing(db: LocalDb, uses: (p: { accountId?: string; categoryId?: string | null }) => boolean): Promise<Ref[]> {
  const ids = [
    ...(await plain(db).toArray()).filter((row) => uses(row)),
    ...(await history(db).toArray()).filter((row) => row.effect === "POSTED" && uses(row)),
    ...(await ledger(db).toArray()).filter((row) => row.postings.some(uses)),
  ].map((row) => row.id);
  return ids.map((localId) => ({ type: TX, localId }));
}

const accountAdapter: EntityAdapter<AccountFields> = {
  type: ACCOUNT,
  order: 111,
  space: "personal",
  tables: [TABLES.accounts, TABLES.transactions, TABLES.history, TABLES.ledger, TABLES.bills, TABLES.savings],
  important: ["name", "archived"],
  text: [],
  outbox: { "finance-account": (op) => [op.entityId] },
  listLocal: (ctx) => listKeys(ctx, TABLES.accounts),
  async read(ctx, localId) {
    const row = await accounts(ctx.db).get(localId);
    if (!row) return null;
    const requires = await oldestFirst(ctx, ACCOUNT, localId, (await accounts(ctx.db).toArray()).filter((a) => a.currency === "IRR"));
    // Only the archiving PATCH waits for them (the CREATE must go first, they need it).
    if (row.archived && (await ctx.rev(ACCOUNT, localId))) {
      requires.push(...(await entriesUsing(ctx.db, (p) => p.accountId === localId)));
      for (const bill of await bills(ctx.db).toArray()) {
        if (bill.accountId !== localId) continue;
        requires.push({ type: BILL, localId: bill.id });
      }
      for (const goal of await savings(ctx.db).toArray()) if (goal.accountId === localId) requires.push({ type: SAVINGS, localId: goal.id });
    }
    return { fields: { name: row.name, currency: row.currency, archived: row.archived }, requires };
  },
  toFields(_ctx, data) {
    const value = data as AccountFields;
    return { name: value.name, currency: value.currency, archived: value.archived };
  },
  command(_ctx, { desired, server }) {
    if (!desired) return null;
    if (!server) return { operation: "FINANCE_ACCOUNT_CREATE", baseRevision: 0, body: { name: desired.name, currency: desired.currency } };
    const body = changed(desired, server, ["currency"]);
    return body ? { operation: "FINANCE_ACCOUNT_PATCH", body } : null;
  },
  async write(ctx, { localId, fields, data }) {
    const stored = await accounts(ctx.db).get(localId);
    await accounts(ctx.db).put({
      createdAt: Date.parse((data as { createdAt: string }).createdAt),
      ...stored,
      id: localId,
      name: fields.name,
      currency: fields.currency as AccountRow["currency"],
      scale: currencyScale(fields.currency),
      archived: fields.archived,
      rev: (stored?.rev ?? 0) + 1,
      updatedAt: ctx.now(),
    });
  },
  remove: async (ctx, localId) => void (await accounts(ctx.db).delete(localId)),
};

type CategoryFields = { name: string; kind: string; position: number; archived: boolean };

const categoryAdapter: EntityAdapter<CategoryFields> = {
  type: CATEGORY,
  order: 110,
  space: "personal",
  tables: [TABLES.categories, TABLES.transactions, TABLES.history, TABLES.ledger, TABLES.budgetDefs],
  important: ["name", "kind", "archived"],
  text: [],
  outbox: { "finance-category": (op) => [op.entityId] },
  listLocal: (ctx) => listKeys(ctx, TABLES.categories),
  async read(ctx, localId) {
    const row = await categories(ctx.db).get(localId);
    if (!row) return null;
    const requires: Ref[] = [];
    if (row.archived && (await ctx.rev(CATEGORY, localId))) {
      requires.push(...(await entriesUsing(ctx.db, (p) => p.categoryId === localId)));
      for (const budget of await budgets(ctx.db).toArray()) if (budget.categoryId === localId) requires.push({ type: BUDGET, localId: budget.id });
    }
    return { fields: { name: row.name, kind: row.kind, position: row.position, archived: row.archived }, requires };
  },
  toFields(_ctx, data) {
    const value = data as CategoryFields;
    return { name: value.name, kind: value.kind, position: value.position, archived: value.archived };
  },
  command(_ctx, { desired, server }) {
    if (!desired) return null;
    if (!server) return { operation: "FINANCE_CATEGORY_CREATE", baseRevision: 0, body: { name: desired.name, kind: desired.kind, position: desired.position } };
    const body = changed(desired, server, ["kind"]);
    return body ? { operation: "FINANCE_CATEGORY_PATCH", body } : null;
  },
  async write(ctx, { localId, fields, data }) {
    const stored = await categories(ctx.db).get(localId);
    await categories(ctx.db).put({
      createdAt: Date.parse((data as { createdAt: string }).createdAt),
      ...stored,
      id: localId,
      name: fields.name,
      kind: fields.kind as CategoryRow["kind"],
      position: fields.position,
      archived: fields.archived,
      rev: (stored?.rev ?? 0) + 1,
      updatedAt: ctx.now(),
    });
  },
  remove: async (ctx, localId) => void (await categories(ctx.db).delete(localId)),
};

// ── transactions ───────────────────────────────────────────────────────────────────────────────────────────────

type Posting = { accountId: string | null; currency: string; amount: string; role: PostingRole; categoryId: string | null };
type TxFields = {
  /** BILL_PAYMENT = a local "paid" mark without an entry: it stays on this device. */
  type: "INCOME" | "EXPENSE" | "TRANSFER" | "ADJUSTMENT" | "BILL_PAYMENT";
  effect: "POSTED" | "REVERSAL";
  state: "POSTED" | "REVERSED";
  localDate: string | null;
  /** A plain income/expense (the Transactions panel): day + time. Everything else: the instant + its zone. */
  time: string | null;
  occurredAt: string | null;
  timezone: string | null;
  note: string | null;
  postings: Posting[];
  rate: { rate: string; conversionDate: string } | null;
};

type ServerTx = {
  type: TxFields["type"];
  effect: TxFields["effect"];
  state: TxFields["state"];
  occurredAt: string;
  localDate: string;
  timezone: string;
  note: string | null;
  postings: (Posting & { id: string; accountId: string; scale: number })[];
  exchangeRate: { sourceCurrency: string; destinationCurrency: string; rate: string; conversionDate: string; rounding: "HALF_UP" } | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  originalId: string | null;
  replacesId: string | null;
  reversalId: string | null;
  replacementId: string | null;
  rootId: string | null;
  restoredFromId: string | null;
  sourceCaptureId: string | null;
  billId: string | null;
  occurrenceKey: string | null;
};

type Entry = { kind: "plain"; row: TransactionRow } | { kind: "history"; row: TxHistoryRow } | { kind: "ledger"; row: LedgerEntry };

async function entryOf(db: LocalDb, id: string): Promise<Entry | null> {
  const live = await plain(db).get(id);
  if (live) return { kind: "plain", row: live };
  const old = await history(db).get(id);
  if (old) return { kind: "history", row: old };
  const other = await ledger(db).get(id);
  return other ? { kind: "ledger", row: other } : null;
}

const effectOf = (entry: Entry) => (entry.row as Partial<TxHistoryRow>).effect ?? "POSTED";
const linksOf = (entry: Entry) => entry.row as { originalId?: string; replacesId?: string; restoredFromId?: string };

const decimalText = (value: string) => (value.includes(".") ? value.replace(/\.?0+$/, "") : value);
const postingKey = (p: Posting) => `${p.role}|${p.accountId}|${p.amount}|${p.categoryId}`;
const sorted = (postings: Posting[]) => postings.sort((a, b) => (postingKey(a) < postingKey(b) ? -1 : 1));

const splitNote = (note: string | null) => {
  const [title = "", ...rest] = (note ?? "").split("\n");
  return { title: title.trim(), note: rest.join("\n").trim() };
};
/** The online client's mapping: first line = title, the rest = note. */
function joinNote(title: string, note: string | undefined): string | null {
  const head = title.trim().replace(/\s*\n\s*/g, " ");
  const rest = note?.trim();
  return rest ? `${head}\n${rest}` : head || null;
}

const clockIn = (instant: string, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(instant));

const isPlain = (tx: Pick<ServerTx, "type" | "postings">) =>
  (tx.type === "INCOME" || tx.type === "EXPENSE") && tx.postings.length === 1 && tx.postings[0]!.currency === "IRR";

/** The server data of a chain entry as last pulled or acknowledged (undefined = not on the server yet). */
async function serverState(ctx: AdapterCtx, localId: string): Promise<{ data: ServerTx; rev: number; blocked: boolean } | undefined> {
  const record = await recordOf(ctx, TX, localId);
  if (!record) return undefined;
  const data = (record.shadow?.data ?? record.baseData) as ServerTx | null | undefined;
  return data ? { data, rev: record.shadow?.rev ?? record.rev, blocked: !!record.blocked } : undefined;
}

const unsent = async (ctx: AdapterCtx, localId: string) => {
  const record = await recordOf(ctx, TX, localId);
  return !record || (!record.rev && !record.shadow);
};
const queued = async (ctx: AdapterCtx, localId: string) => {
  const record = await recordOf(ctx, TX, localId);
  return !!record && !!(await opsTable(ctx.db).where("recordKey").equals(record.key).count());
};

async function plainFields(ctx: AdapterCtx, row: TransactionRow, effect: TxFields["effect"], state: TxFields["state"]): Promise<{ fields: TxFields; requires: Ref[] }> {
  const requires: Ref[] = [];
  let categoryLocal: string | null = row.categoryId ?? null;
  // A row that came from the server without a category (e.g. a bill payment) stays without one.
  // A bill payment has the bill's category (none for a bill made here), never a filled-in one, and no note.
  const needsCategory = row.kind === "expense" && !row.billId && !categoryLocal && !(await ctx.rev(TX, row.id));
  if (needsCategory) categoryLocal = expenseCategoryIds((await categories(ctx.db).toArray()).sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))).get(row.category ?? "other") ?? null;
  requires.push({ type: ACCOUNT, localId: row.accountId ?? PENDING });
  if (categoryLocal || needsCategory) requires.push({ type: CATEGORY, localId: categoryLocal ?? PENDING });
  const reversal = effect === "REVERSAL";
  const units = toUnits(row.amountRial, IRR_SCALE) * (row.kind === "income" ? 1n : -1n) * (reversal ? -1n : 1n);
  const type = row.kind === "income" ? "INCOME" : "EXPENSE";
  return {
    fields: {
      type,
      effect,
      state,
      localDate: row.day,
      time: row.time && row.time !== "00:00" ? row.time : null,
      occurredAt: null,
      timezone: null,
      note: reversal || row.billId ? null : joinNote(row.title, row.note),
      postings: [{ accountId: await sid(ctx, ACCOUNT, row.accountId), currency: "IRR", amount: fromUnits(units, IRR_SCALE), role: type, categoryId: await sid(ctx, CATEGORY, categoryLocal) }],
      rate: null,
    },
    requires,
  };
}

async function ledgerFields(ctx: AdapterCtx, row: LedgerEntry): Promise<{ fields: TxFields; requires: Ref[] }> {
  const requires: Ref[] = [];
  const postings: Posting[] = [];
  for (const p of row.postings) {
    requires.push({ type: ACCOUNT, localId: p.accountId });
    if (p.categoryId) requires.push({ type: CATEGORY, localId: p.categoryId });
    postings.push({ accountId: await sid(ctx, ACCOUNT, p.accountId), currency: p.currency, amount: money(p.amount, p.currency), role: p.role, categoryId: await sid(ctx, CATEGORY, p.categoryId) });
  }
  return {
    fields: {
      type: row.type,
      effect: row.effect ?? "POSTED",
      state: row.state ?? "POSTED",
      localDate: row.localDate,
      time: null,
      occurredAt: new Date(row.occurredAt).toISOString(),
      timezone: row.timezone,
      note: row.note,
      postings: sorted(postings),
      rate: row.exchangeRate ? { rate: decimalText(row.exchangeRate.rate), conversionDate: row.exchangeRate.conversionDate } : null,
    },
    requires,
  };
}

/** The occurrence a bill's versions (as fields) give for `key`; none when it is archived or not due then. */
function dueIn(billId: string, versions: BillVersionFields[], key: string) {
  const list = versions.map((v, index): BillVersionRow => ({ ...v, id: `${billId}:${index + 1}`, billId, seq: index + 1, current: true, currency: "IRR" }));
  return billOccurrences(list, key, key)[0];
}

/*
 * How many of this device's versions the server already holds, in order. Not a common prefix: after two devices changed
 * one bill, the server also has the other one's version in between.
 */
function held(server: BillVersionFields[], local: BillVersionFields[]): number {
  let found = 0;
  for (const version of server) if (same(version, local[found])) found++;
  return found;
}

/** The bill as this device has it and as the server last agreed to it; null while it is not on the server. */
async function billSides(ctx: AdapterCtx, billId: string) {
  const record = await recordOf(ctx, BILL, billId);
  const base = record?.base as BillFields | null | undefined;
  if (!record?.rev || !base) return null;
  const rows = (await billVersions(ctx.db).where("billId").equals(billId).toArray()).sort((a, b) => a.seq - b.seq);
  const currency = base.currency;
  const local = rows.map((v) => versionFields(v, currency));
  return { base: base.versions, local, unsent: !same(local, base.versions) };
}

/*
 * BILL_PAY posts the amount of the version the SERVER has: it waits until that is the amount paid here. With nothing of
 * the bill left to send, the server's terms are the agreed ones. A count of versions is not enough: two devices can each
 * have made a "version 2" of their own.
 */
async function billReady(ctx: AdapterCtx, mark: BillPaymentRow): Promise<boolean> {
  const sides = await billSides(ctx, mark.billId);
  if (!sides) return false;
  if (!sides.unsent) return true;
  const paid = sides.local[(mark.versionSeq ?? sides.local.length) - 1];
  const theirs = dueIn(mark.billId, sides.base, mark.key);
  return !!paid && !!theirs && theirs.version.amount === paid.amount;
}

/** The mark of the bill payment this entry IS (not of its reversal, restored copy or replacement). */
async function paymentOf(ctx: AdapterCtx, entry: Entry): Promise<BillPaymentRow | undefined> {
  const { id, billId, occurrenceKey } = entry.row as TransactionRow;
  if (!billId) return undefined;
  const mark = await payments(ctx.db).get(`${billId}:${occurrenceKey}`);
  return mark?.transactionId === id ? mark : undefined;
}

const CHAIN_FIELDS = ["originalId", "replacesId", "restoredFromId", "rootId", "reversalId", "replacementId"] as const;

type Linked = { id: string; originalId?: string; replacesId?: string; restoredFromId?: string; billId?: string; rootId?: string };

/** The entry and everything made from it here (reversals, restored copies, replacements). */
async function chainFrom(db: LocalDb, id: string): Promise<{ table: string; row: Linked }[]> {
  const all: { table: string; row: Linked }[] = [];
  for (const name of [TABLES.transactions, TABLES.history, TABLES.ledger]) for (const row of (await db.table(name).toArray()) as Linked[]) all.push({ table: name, row });
  const ids = new Set([id]);
  for (let size = 0; size !== ids.size; ) {
    size = ids.size;
    for (const { row } of all) if ([row.originalId, row.replacesId, row.restoredFromId].some((from) => from && ids.has(from))) ids.add(row.id);
  }
  return all.filter(({ row }) => ids.has(row.id));
}

/** A server payment that was deleted (not corrected): it is no reason to drop a payment this device still shows. */
const withdrawn = (data: unknown) => {
  const tx = data as Partial<ServerTx> | null | undefined;
  return tx?.state === "REVERSED" && !tx.replacementId;
};

/**
 * The server holds `into` as THE payment of this occurrence, and this device's own one never got there: one expense
 * must remain. An untouched (or undone) tick is dropped; an entry the person corrected on top of it becomes a
 * correction of the server's payment.
 */
async function dropOwnPayment(ctx: AdapterCtx, mark: BillPaymentRow, into: string): Promise<void> {
  const chain = await chainFrom(ctx.db, mark.transactionId!);
  for (const { row } of chain) {
    const record = await recordOf(ctx, TX, row.id);
    if (record && (record.rev || record.shadow || (await opsTable(ctx.db).where("recordKey").equals(record.key).count()))) return;
  }
  for (const { table: name, row } of chain) {
    if (name === TABLES.transactions && !row.billId) {
      await ctx.db.table(name).put({ ...row, replacesId: into, rootId: into });
      continue;
    }
    await ctx.db.table(name).delete(row.id);
    const record = await recordOf(ctx, TX, row.id);
    if (record) await recordsTable(ctx.db).delete(record.key);
  }
  await payments(ctx.db).put({ ...mark, transactionId: into });
}

/** A transaction command body (FinancePost) from the fields. */
function postBody(fields: TxFields): Record<string, unknown> {
  const plainRow = fields.occurredAt === null;
  const timezone = plainRow ? getPlannerTimeZone() : fields.timezone;
  const occurredAt = plainRow ? new Date(instantAtTime(fields.localDate!, fields.time ?? "00:00")).toISOString() : fields.occurredAt;
  const common = { occurredAt, timezone, localDate: fields.localDate, note: fields.note };
  const abs = (amount: string) => amount.replace(/^-/, "");
  const by = (role: PostingRole) => fields.postings.find((p) => p.role === role);
  if (fields.type === "TRANSFER") {
    const out = by("TRANSFER_OUT")!;
    const into = by("TRANSFER_IN")!;
    const fee = by("FEE");
    return {
      ...common,
      type: "TRANSFER",
      sourceAccountId: out.accountId,
      destinationAccountId: into.accountId,
      sourceAmount: abs(out.amount),
      destinationAmount: abs(into.amount),
      ...(fields.rate ?? {}),
      ...(fee ? { fee: { amount: abs(fee.amount), categoryId: fee.categoryId } } : {}),
    };
  }
  const [only] = fields.postings;
  return {
    ...common,
    type: fields.type,
    accountId: only!.accountId,
    amount: abs(only!.amount),
    categoryId: only!.categoryId,
    ...(fields.type === "ADJUSTMENT" ? { direction: only!.amount.startsWith("-") ? "OUT" : "IN" } : {}),
  };
}

async function categoryName(ctx: AdapterCtx, serverId: string, localId: string): Promise<string | null> {
  const row = await categories(ctx.db).get(localId);
  if (row) return row.name;
  const record = await recordsTable(ctx.db).get(joinKey(CATEGORY, serverId));
  return ((record?.shadow?.data ?? record?.baseData) as { name?: string } | null | undefined)?.name ?? null;
}

/** The unsent local entry that is the same action as this server entry (reverse / correct / undo of one entry). */
async function twinOf(ctx: AdapterCtx, serverId: string, data: ServerTx): Promise<string | null> {
  if (await entryOf(ctx.db, serverId)) return null;
  const rows = async () => [...(await plain(ctx.db).toArray()), ...(await history(ctx.db).toArray())] as (TransactionRow & Partial<TxHistoryRow>)[];
  let found: string | undefined;
  // A bill payment is matched by its occurrence in `write`, not by id.
  if (data.effect === "REVERSAL") {
    const original = await lid(ctx, TX, data.originalId);
    found = (await rows()).find((r) => r.effect === "REVERSAL" && r.originalId === original)?.id;
  } else if (data.replacesId) {
    const original = await ctx.localId(TX, data.replacesId);
    found = (await rows()).find((r) => r.replacesId === original)?.id;
  } else if (data.restoredFromId) {
    const original = await ctx.localId(TX, data.restoredFromId);
    found = (await rows()).find((r) => r.restoredFromId === original)?.id;
  }
  // A command already queued must be answered first: the server's entry stays separate until then (see `merge`).
  return found && (await unsent(ctx, found)) && !(await queued(ctx, found)) ? found : null;
}

/** Keeps the neighbours' chain pointers on this device in step with the entry just written. */
async function relink(ctx: AdapterCtx, id: string, links: { originalId?: string; replacesId?: string; replacementId?: string }): Promise<void> {
  const patch = async (target: string, change: Partial<TxHistoryRow>) => {
    const entry = await entryOf(ctx.db, target);
    if (entry) await ctx.db.table(entry.kind === "plain" ? TABLES.transactions : entry.kind === "history" ? TABLES.history : TABLES.ledger).put({ ...entry.row, ...change });
  };
  if (links.originalId && (await history(ctx.db).get(links.originalId))) await patch(links.originalId, { reversalId: id });
  if (links.replacesId && (await history(ctx.db).get(links.replacesId))) await patch(links.replacesId, { replacementId: id });
  if (links.replacementId) await patch(links.replacementId, { replacesId: id });
}

/*
 * Reached when the server refused a queued REVERSE / CORRECT / RESTORE and named another record (usually the entry
 * acted on). The engine then drops `from`'s sync record; its row and outbox row stay and are planned again. When
 * another device's entry for the same action is already here, it is bound to `from`'s row, so the two meet as one
 * record: identical = settled, different = the person decides, counted once either way.
 */
async function mergeRefused(ctx: AdapterCtx, from: string, into: string): Promise<void> {
  const entry = await entryOf(ctx.db, from);
  if (!entry) return;
  const links = linksOf(entry);
  const reversal = effectOf(entry) === "REVERSAL";
  const payment = await paymentOf(ctx, entry);
  // Refused as already paid: `into` is the other device's payment.
  if (payment) {
    const theirs = (await recordsTable(ctx.db).where("localKey").equals(joinKey(TX, into)).first()) ?? undefined;
    if (entry.kind === "history" || !withdrawn(theirs?.shadow?.data ?? theirs?.baseData)) return dropOwnPayment(ctx, payment, into);
    // Theirs was deleted before this device heard of it: the expense shown here stays, as an ordinary entry.
    const { billId: _bill, occurrenceKey: _key, ...plainEntry } = entry.row as TransactionRow;
    await ctx.db.table(entry.kind === "plain" ? TABLES.transactions : TABLES.ledger).put(plainEntry);
    await payments(ctx.db).put({ ...payment, transactionId: into });
    return;
  }
  if (links.restoredFromId) {
    const other = await entryOf(ctx.db, into);
    // The same undo made twice: the server's copy is the one that stays.
    if (other && linksOf(other).restoredFromId === links.restoredFromId) await ctx.db.table(entry.kind === "plain" ? TABLES.transactions : TABLES.history).delete(from);
    return;
  }
  const target = reversal ? links.originalId : links.replacesId;
  if (!target) return;
  const targetId = await ctx.serverId(TX, target);
  const twin = (await recordsTable(ctx.db).where("type").equals(TX).toArray()).find((record) => {
    const data = (record.shadow?.data ?? record.baseData) as ServerTx | null | undefined;
    if (!data || record.localId === from) return false;
    return reversal ? data.effect === "REVERSAL" && data.originalId === targetId : data.effect === "POSTED" && data.replacesId === targetId;
  });
  if (!twin) return;
  const data = (twin.shadow?.data ?? twin.baseData) as ServerTx;
  for (const name of [TABLES.transactions, TABLES.history]) await ctx.db.table(name).delete(twin.localId);
  await recordsTable(ctx.db).put({ ...twin, localId: from, localKey: joinKey(TX, from), rev: 0, base: null, baseData: null, shadow: { rev: data.revision, deleted: false, data }, planned: 1 });
  await relink(ctx, from, reversal ? { originalId: target } : { replacesId: target });
}

/*
 * After two devices corrected one entry, "keep mine" leaves this device's row differing from the server's entry. An
 * entry can not be edited, so it becomes what editing does here: the server's entry is reversed and this device's
 * content is a new entry with ids of its own (so a lost response is answered with the same entry).
 */
async function correctKept(ctx: AdapterCtx): Promise<void> {
  const { db } = ctx;
  await commitFinance(
    db,
    async (emit) => {
      for (const record of await recordsTable(db).where("type").equals(TX).toArray()) {
        if (!record.base || record.shadow || record.blocked || record.deleted || !record.rev) continue;
        const entry = await entryOf(db, record.localId);
        if (!entry || entry.kind === "history" || (await opsTable(db).where("recordKey").equals(record.key).count())) continue;
        // A bill payment is never edited in place (an edit is a new entry), so a difference is the server's posting of
        // the occurrence, e.g. an amount changed on another device before this tick arrived: it is taken as it is.
        if (await paymentOf(ctx, entry)) {
          const { fields } = entry.kind === "ledger" ? await ledgerFields(ctx, entry.row) : await plainFields(ctx, entry.row, "POSTED", "POSTED");
          if (!same(fields, record.base)) await txAdapter.write(ctx, { localId: record.localId, fields: record.base as TxFields, data: record.baseData, scopeId: record.scope });
          continue;
        }
        const mine = await plain(db).get(record.localId);
        if (!mine) continue;
        const { fields } = await plainFields(ctx, mine, "POSTED", "POSTED");
        if (same(fields, record.base)) continue;
        const theirs = record.id;
        const nextId = crypto.randomUUID();
        const now = ctx.now();
        // The record follows the server's entry to a row of its own, under the server's id.
        await plain(db).delete(mine.id);
        await idsTable(db).delete(record.localKey);
        await recordsTable(db).put({ ...record, localId: theirs, localKey: joinKey(TX, theirs), planned: 0 });
        await txAdapter.write(ctx, { localId: theirs, fields: record.base as TxFields, data: record.baseData, scopeId: record.scope });
        const { replacesId: _replaces, rootId: _root, restoredFromId: _restored, billId: _bill, occurrenceKey: _key, ...content } = mine;
        const next: TransactionRow = { ...content, id: nextId, rev: 1, updatedAt: now };
        const before = await plain(db).get(theirs);
        if (before) {
          const rootId = before.rootId ?? theirs;
          const reversalId = crypto.randomUUID();
          const original: TxHistoryRow = { ...before, rev: before.rev + 1, updatedAt: now, effect: "POSTED", state: "REVERSED", rootId, reversalId, replacementId: nextId };
          const { idem: _idem, sourceCaptureId: _capture, replacesId: _r, restoredFromId: _f, note: _note, ...rest } = before;
          const reversal: TxHistoryRow = { ...rest, id: reversalId, rev: 1, createdAt: now, updatedAt: now, effect: "REVERSAL", state: "POSTED", rootId, originalId: theirs };
          await plain(db).delete(theirs);
          await history(db).bulkPut([original, reversal]);
          Object.assign(next, { replacesId: theirs, rootId });
          emit({ entityType: "finance-transaction", entityId: theirs, op: "update", baseRev: before.rev, payload: { ...original } });
          emit({ entityType: "finance-transaction", entityId: reversalId, op: "create", payload: { ...reversal } });
        }
        await plain(db).add(next);
        emit({ entityType: "finance-transaction", entityId: nextId, op: "create", payload: { ...next } });
      }
    },
    [db.table("syncRecords"), db.table("syncIds"), db.table("syncOps")],
  );
}

/*
 * A payment not yet sent whose occurrence the synced bill no longer has (archived or moved on another device): the
 * server would refuse BILL_PAY for ever, and the money would stay here only. It goes as an ordinary entry, with its
 * title, under an id made from the bill and the occurrence, so that two devices that both paid it make one entry. The
 * mark still shows it paid on this device. A payment already queued is left to the server's answer (it may have the
 * occurrence as paid), and one the server is known to hold wins.
 */
async function detachOrphanedPayments(ctx: AdapterCtx): Promise<void> {
  const { db } = ctx;
  const orphaned = async (mark: BillPaymentRow) => {
    if (!mark.transactionId || !(await unsent(ctx, mark.transactionId))) return false;
    const record = await recordOf(ctx, TX, mark.transactionId);
    // Kept on this device by the person, or a send still awaiting its answer. A refused one is what this is for.
    if (record?.keptLocal) return false;
    if (record && (await opsTable(db).where("recordKey").equals(record.key).filter((op) => op.state !== "rejected").count())) return false;
    const entry = await entryOf(db, mark.transactionId);
    if (!entry || !(await paymentOf(ctx, entry))) return false;
    const sides = await billSides(ctx, mark.billId);
    return !!sides && !sides.unsent && !dueIn(mark.billId, sides.base, mark.key);
  };
  const names = [...new Set([...txAdapter.tables, "syncRecovery"])];
  for (const found of await payments(db).toArray()) {
    if (!(await orphaned(found))) continue;
    const billId = await ctx.serverId(BILL, found.billId);
    // Made outside the transaction: hashing would end it.
    const sharedId = await derivedUuid(`bill-payment:${billId}:${found.key}`);
    await db.transaction("rw", names.map((name) => db.table(name)), async () => {
      const mark = await payments(db).get(found.id);
      if (!mark?.transactionId || !(await orphaned(mark))) return;
      const linked = (await recordsTable(db).where("type").equals(TX).toArray()).find((record) => {
        const data = (record.shadow?.data ?? record.baseData) as ServerTx | null | undefined;
        return data?.billId === billId && data.occurrenceKey === mark.key && data.effect === "POSTED" && !withdrawn(data);
      });
      if (linked) return dropOwnPayment(ctx, mark, linked.localId);
      const twin = await entryOf(db, sharedId);
      // The other device's ordinary entry of this occurrence is already here, posted or since corrected. Only one that
      // was deleted there leaves this device's expense to stand.
      if (twin && ((twin.row as Partial<TxHistoryRow>).state !== "REVERSED" || (twin.row as Partial<TxHistoryRow>).replacementId)) return dropOwnPayment(ctx, mark, sharedId);
      const original = mark.transactionId;
      const rename = !twin;
      for (const { table: name, row } of await chainFrom(db, original)) {
        const { billId: _bill, occurrenceKey: _key, ...rest } = row as Linked & { occurrenceKey?: string };
        const next = rest as Record<string, unknown>;
        // The entry takes the shared id and everything made from it here follows.
        if (rename) for (const field of CHAIN_FIELDS) if (next[field] === original) next[field] = sharedId;
        const renamed = rename && row.id === original;
        const record = await recordOf(ctx, TX, row.id);
        if (record) {
          await opsTable(db).where("recordKey").equals(record.key).delete();
          await db.table("syncRecovery").delete(`${record.key}|refused`);
          if (renamed) await recordsTable(db).delete(record.key);
          else {
            delete record.blocked;
            delete record.lastCommand;
            await recordsTable(db).put({ ...record, planned: 1 });
          }
        }
        if (renamed) await db.table(name).delete(row.id);
        await db.table(name).put(renamed ? { ...next, id: sharedId } : next);
      }
      if (rename) await payments(db).put({ ...mark, transactionId: sharedId });
    });
  }
}

/*
 * Every transaction row has a sync record. `mergeRefused` makes the engine drop one, and a row from a first upload
 * (or edited while Sync was off) has no outbox row to bring it back: it would stay here while everything says synced.
 */
async function planForgotten(ctx: AdapterCtx): Promise<void> {
  const { db } = ctx;
  const names = [...txAdapter.tables, "syncIds"];
  await db.transaction("rw", names.map((name) => db.table(name)), async () => {
    for (const localId of await txAdapter.listLocal(ctx)) {
      if (await recordOf(ctx, TX, localId)) continue;
      const id = await ctx.serverId(TX, localId);
      if (!(await recordsTable(db).get(joinKey(TX, id)))) await recordsTable(db).put({ ...blankRecord(TX, id, localId), planned: 1 });
    }
  });
}

const txAdapter: EntityAdapter<TxFields> = {
  type: TX,
  order: 100,
  space: "personal",
  tables: [TABLES.transactions, TABLES.history, TABLES.ledger, TABLES.billPayments, TABLES.bills, TABLES.billVersions, TABLES.categories, "captureInbox", "syncRecords", "syncOps", "syncIds"],
  important: ["type", "state", "localDate", "note", "postings"],
  text: [],
  outbox: {
    "finance-transaction": (op) => [op.entityId],
    "finance-ledger-entry": (op) => [op.entityId],
    "finance-bill-payment": (op) => [(op.payload as { transactionId?: string } | undefined)?.transactionId ?? op.entityId],
  },
  /*
   * Met with no common base, and the server's state is taken without a question:
   * an untouched payment of this device against the server's (the first one recorded stands), and an entry that is
   * only older here (a restored Backup): what was reversed or corrected on the server stays so, or it counts twice.
   */
  async pristine(ctx, localId) {
    const entry = await entryOf(ctx.db, localId);
    if (!entry || entry.kind === "history") return false;
    const theirs = (await recordOf(ctx, TX, localId))?.shadow?.data as ServerTx | null | undefined;
    if (theirs?.state === "REVERSED" && theirs.effect === "POSTED") {
      const mine = (await txAdapter.read(ctx, localId))?.fields;
      const other = await txAdapter.toFields(ctx, theirs);
      // The category is left out: a Backup from before the first Sync has none on the row yet.
      const content = (f: TxFields) => ({ ...f, state: null, postings: f.postings.map((p) => ({ ...p, categoryId: null })) });
      if (mine && same(content(mine), content(other))) return true;
    }
    return !!(await payments(ctx.db).filter((mark) => mark.transactionId === localId).count()) && !withdrawn(theirs);
  },
  localIdOf: (ctx, serverId, data) => (data ? twinOf(ctx, serverId, data as ServerTx) : null),
  merge: mergeRefused,
  async listLocal(ctx) {
    const ids = [...(await listKeys(ctx, TABLES.transactions)), ...(await listKeys(ctx, TABLES.history)), ...(await listKeys(ctx, TABLES.ledger))];
    const known = new Set(ids);
    for (const mark of await payments(ctx.db).toArray()) if (!mark.transactionId && !known.has(mark.id)) ids.push(mark.id);
    return ids;
  },
  async read(ctx, localId) {
    const entry = await entryOf(ctx.db, localId);
    if (!entry) {
      const mark = await payments(ctx.db).get(localId);
      if (!mark || mark.transactionId) return null;
      return {
        fields: { type: "BILL_PAYMENT", effect: "POSTED", state: "POSTED", localDate: null, time: null, occurredAt: null, timezone: null, note: null, postings: [], rate: null },
        waiting: "bill-mark-only",
      };
    }
    const links = linksOf(entry);
    const effect = effectOf(entry);
    // Another device reversed the same entry first: this local reversal is history only, there is nothing to send.
    if (effect === "REVERSAL" && links.originalId && (await unsent(ctx, localId)) && (await serverState(ctx, links.originalId))?.data.state === "REVERSED") return null;
    const state = entry.kind === "plain" ? "POSTED" : ((entry.row as Partial<TxHistoryRow>).state ?? "POSTED");
    const read = entry.kind === "ledger" ? await ledgerFields(ctx, entry.row) : await plainFields(ctx, entry.row, effect, state);
    const predecessor = effect === "REVERSAL" ? links.originalId : (links.replacesId ?? links.restoredFromId);
    // A chain entry names what it acts on; accounts and categories only matter for money it posts itself.
    const requires = effect === "REVERSAL" ? [] : read.requires;
    if (predecessor) requires.push({ type: TX, localId: predecessor });
    // The server posts the amount of the version it has: the one that was paid must be there.
    const payment = (await unsent(ctx, localId)) ? await paymentOf(ctx, entry) : undefined;
    if (payment) requires.push({ type: BILL, localId: (await billReady(ctx, payment)) ? payment.billId : PENDING });
    return { fields: read.fields, requires };
  },
  toFields(_ctx, data) {
    const tx = data as ServerTx;
    const simple = isPlain(tx);
    const time = simple ? clockIn(tx.occurredAt, tx.timezone) : null;
    const parts = splitNote(tx.note);
    return {
      type: tx.type,
      effect: tx.effect,
      state: tx.state,
      localDate: tx.localDate,
      time: time === "00:00" ? null : time,
      occurredAt: simple ? null : new Date(tx.occurredAt).toISOString(),
      timezone: simple ? null : tx.timezone,
      note: simple ? (tx.effect === "REVERSAL" ? null : joinNote(parts.title, parts.note)) : tx.note,
      postings: sorted(tx.postings.map((p) => ({ accountId: p.accountId, currency: p.currency, amount: money(p.amount, p.currency), role: p.role, categoryId: p.categoryId }))),
      rate: tx.exchangeRate ? { rate: decimalText(tx.exchangeRate.rate), conversionDate: tx.exchangeRate.conversionDate } : null,
    };
  },
  async command(ctx, { localId, id, desired, server }): Promise<Command | null> {
    if (!desired) return null; // money is never deleted
    if (desired.type === "BILL_PAYMENT") return null;
    const entry = await entryOf(ctx.db, localId);
    if (!entry) return null;
    // Entries are immutable: nothing is ever patched (see `correctKept` for "keep mine").
    if (server) return null;
    const payment = await paymentOf(ctx, entry);
    if (payment) {
      // Never FINANCE_TX_POST: the server posts the entry itself, under this record's id.
      const { occurredAt, timezone } = postBody(desired);
      return {
        operation: "FINANCE_BILL_PAY",
        parentId: await ctx.serverId(BILL, payment.billId),
        baseRevision: await ctx.rev(BILL, payment.billId),
        body: { occurrenceKey: payment.key, occurredAt, timezone },
      };
    }
    const links = linksOf(entry);
    const post: Command = { operation: "FINANCE_TX_POST", baseRevision: 0, body: postBody(desired) };
    const target = desired.effect === "REVERSAL" ? links.originalId : (links.replacesId ?? links.restoredFromId);
    if (!target) {
      const linked = await fromCapture(ctx, (entry.row as { sourceCaptureId?: string | null }).sourceCaptureId, post.body as Record<string, unknown>);
      return linked === undefined ? post : linked;
    }
    const before = await serverState(ctx, target);
    if (!before || before.blocked) return null;
    const resourceId = await ctx.serverId(TX, target);
    const live = before.data.state === "POSTED";
    if (desired.effect === "REVERSAL") {
      // A correction's reversal is made by its replacement's CORRECT.
      const replaced = [...(await plain(ctx.db).toArray()), ...(await history(ctx.db).toArray())].some((r) => r.replacesId === target);
      return live && !replaced ? { operation: "FINANCE_TX_REVERSE", resourceId, baseRevision: before.rev, body: { reversalId: id } } : null;
    }
    if (links.replacesId) {
      // Corrected elsewhere: that replacement arrives and meets this one. Only deleted: keep the amount as its own entry.
      if (!live) return before.data.replacementId ? null : post;
      const reversal = (await history(ctx.db).toArray()).find((r) => r.effect === "REVERSAL" && r.originalId === target);
      return {
        operation: "FINANCE_TX_CORRECT",
        resourceId,
        baseRevision: before.rev,
        body: { replacement: postBody(desired), replacementId: id, ...(reversal ? { reversalId: await ctx.serverId(TX, reversal.id) } : {}) },
      };
    }
    return live ? null : { operation: "FINANCE_TX_RESTORE", baseRevision: 0, body: { restoredFromId: resourceId } };
  },
  async write(ctx, { localId, fields, data }) {
    const tx = data as ServerTx;
    const stored = await entryOf(ctx.db, localId);
    const originalId = await lid(ctx, TX, tx.originalId);
    const replacesId = await lid(ctx, TX, tx.replacesId);
    const restoredFromId = await lid(ctx, TX, tx.restoredFromId);
    const reversalId = await lid(ctx, TX, tx.reversalId);
    const replacementId = await lid(ctx, TX, tx.replacementId);
    const sourceCaptureId = tx.sourceCaptureId ?? (stored?.row as { sourceCaptureId?: string } | undefined)?.sourceCaptureId;
    const isHistory = fields.effect === "REVERSAL" || fields.state === "REVERSED";
    const createdAt = (stored?.row.createdAt as number | undefined) ?? Date.parse(tx.createdAt);
    const chain = {
      ...(isHistory ? { effect: fields.effect, state: fields.state, ...(originalId ? { originalId } : {}), ...(reversalId ? { reversalId } : {}), ...(replacementId ? { replacementId } : {}) } : {}),
      ...(replacesId ? { replacesId } : {}),
      ...(restoredFromId ? { restoredFromId } : {}),
    };
    // The bill link: from the server's entry, else kept from this row or the entry it reverses / restores (the server
    // puts it on neither, but they stay without a note and category like it). A replacement is a plain entry.
    const source = originalId ?? restoredFromId;
    const origin = (source ? (await entryOf(ctx.db, source))?.row : undefined) as TransactionRow | undefined;
    const kept = [stored?.row as TransactionRow | undefined, origin].find((r) => r?.billId);
    const marker: { billId?: string; occurrenceKey?: string } =
      tx.billId && tx.occurrenceKey ? { billId: await ctx.localId(BILL, tx.billId), occurrenceKey: tx.occurrenceKey } : !replacesId && kept ? { billId: kept.billId, occurrenceKey: kept.occurrenceKey } : {};
    let target: string;
    let row: Record<string, unknown>;
    if (fields.occurredAt === null) {
      const [posting] = fields.postings;
      const kind = fields.type === "INCOME" ? "income" : "expense";
      const accountId = await lid(ctx, ACCOUNT, posting!.accountId);
      const categoryId = await lid(ctx, CATEGORY, posting!.categoryId);
      const old = stored && stored.kind !== "ledger" ? stored.row : undefined;
      let category = old?.category ?? null;
      if (kind === "expense" && (!old || old.categoryId !== categoryId)) {
        const name = posting!.categoryId ? await categoryName(ctx, posting!.categoryId, categoryId!) : null;
        if (posting!.categoryId && name === null) return false;
        const key = name?.trim().toLowerCase() ?? "";
        category = (FINANCE_CATEGORIES as readonly string[]).includes(key) ? (key as TransactionRow["category"]) : "other";
      }
      const units = toUnits(posting!.amount.replace(/^-/, ""), IRR_SCALE);
      let parts = splitNote(fields.note);
      if (fields.effect === "REVERSAL") {
        // A reversal carries no note on the server; here it shows the original's title.
        const original = originalId ? await serverState(ctx, originalId) : undefined;
        parts = { title: old?.title || splitNote(original?.data.note ?? null).title, note: "" };
      }
      if (marker.billId && !parts.title) {
        const title = old?.title || origin?.title || (await bills(ctx.db).get(marker.billId))?.name;
        if (!title) return false; // the bill arrives first
        parts = { title, note: "" };
      }
      const next: Record<string, unknown> = {
        ...old,
        id: localId,
        kind,
        amountToman: unitsToToman(units),
        amountRial: fromUnits(units, IRR_SCALE),
        category: kind === "income" ? null : category,
        title: parts.title,
        day: fields.localDate,
        time: fields.time,
        createdAt,
        rev: tx.revision,
        updatedAt: ctx.now(),
      };
      for (const key of ["note", "accountId", "categoryId", "sourceCaptureId", "replacesId", "restoredFromId", "rootId", "effect", "state", "originalId", "reversalId", "replacementId", "billId", "occurrenceKey"]) delete next[key];
      Object.assign(next, marker);
      const rootId = await lid(ctx, TX, tx.rootId);
      Object.assign(next, chain, parts.note ? { note: parts.note } : {}, accountId ? { accountId } : {}, categoryId ? { categoryId } : {}, sourceCaptureId ? { sourceCaptureId } : {}, rootId ? { rootId } : isHistory ? { rootId: localId } : {});
      target = isHistory ? TABLES.history : TABLES.transactions;
      row = next;
    } else {
      const old = stored?.kind === "ledger" ? stored.row : undefined;
      const postings = [];
      for (const [index, p] of fields.postings.entries())
        postings.push({
          id: old?.postings[index]?.id ?? tx.postings[index]!.id,
          accountId: await ctx.localId(ACCOUNT, p.accountId!),
          currency: p.currency,
          scale: currencyScale(p.currency),
          amount: p.amount,
          role: p.role,
          categoryId: (await lid(ctx, CATEGORY, p.categoryId)) ?? null,
        });
      row = {
        ...(old?.idem ? { idem: old.idem } : {}),
        id: localId,
        type: fields.type,
        occurredAt: fields.occurredAt,
        localDate: fields.localDate,
        timezone: fields.timezone,
        note: fields.note,
        sourceCaptureId: sourceCaptureId ?? null,
        postings,
        exchangeRate: tx.exchangeRate ? { ...tx.exchangeRate, rate: old?.exchangeRate?.rate ?? decimalText(tx.exchangeRate.rate) } : null,
        createdAt,
        rev: tx.revision,
        updatedAt: ctx.now(),
        ...chain,
        ...marker,
      };
      target = TABLES.ledger;
    }
    for (const name of [TABLES.transactions, TABLES.history, TABLES.ledger]) if (name !== target) await ctx.db.table(name).delete(localId);
    await ctx.db.table(target).put(row);
    await relink(ctx, localId, { originalId, replacesId, replacementId });
    // The reversal may have arrived before its original: give it the title now.
    const reversal = reversalId && fields.occurredAt === null ? await history(ctx.db).get(reversalId) : undefined;
    if (reversal && !reversal.title) await history(ctx.db).put({ ...reversal, ...marker, title: String(row.title) });
    if (tx.billId && tx.occurrenceKey && tx.effect === "POSTED") {
      const billId = marker.billId!;
      const id = `${billId}:${tx.occurrenceKey}`;
      const mark = await payments(ctx.db).get(id);
      if (!mark?.transactionId) {
        await payments(ctx.db).put({ ...(mark ?? { id, billId, key: tx.occurrenceKey, paidAt: Date.parse(tx.occurredAt), rev: 1, updatedAt: ctx.now() }), transactionId: localId });
        // An older mark of this device now has the other device's entry: nothing of it is left to report.
        const waiting = await recordOf(ctx, TX, id);
        if (waiting && !waiting.rev) await recordsTable(ctx.db).delete(waiting.key);
      } else if (mark.transactionId !== localId && !withdrawn(tx)) await dropOwnPayment(ctx, mark, localId);
    }
  },
  async remove(ctx, localId) {
    for (const name of [TABLES.transactions, TABLES.history, TABLES.ledger]) await ctx.db.table(name).delete(localId);
  },
  /*
   * The server needs an account for every posting and a category id for a category. Rows written without them
   * (plain expenses, bills, rows older than the ledger) get the ones the online client would use, created when
   * missing, through the ordinary outbox. Only rows that are not on the server yet are touched.
   */
  async prepare(ctx) {
    const { db } = ctx;
    await detachOrphanedPayments(ctx);
    // `mergeRefused` binds a server entry to another local row; the engine drops that row's id mapping right after.
    await db.transaction("rw", [db.table("syncRecords"), db.table("syncIds")], async () => {
      for (const record of await recordsTable(db).where("type").equals(TX).toArray())
        if (record.key !== record.localKey && !(await idsTable(db).get(record.localKey))) await idsTable(db).put({ key: record.localKey, server: record.key });
    });
    await commitFinance(
      db,
      async (emit) => {
        let wallet: string | undefined;
        const walletId = async () => {
          if (wallet) return wallet;
          const live = (await accounts(db).toArray()).filter((a) => a.currency === "IRR" && !a.archived).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
          if (live[0]) return (wallet = live[0].id);
          const row: AccountRow = { id: crypto.randomUUID(), name: "Personal", currency: "IRR", scale: IRR_SCALE, archived: false, createdAt: ctx.now(), rev: 1, updatedAt: ctx.now() };
          await accounts(db).add(row);
          emit({ entityType: "finance-account", entityId: row.id, op: "create", payload: { ...row } });
          return (wallet = row.id);
        };
        const categoryId = async (name: (typeof FINANCE_CATEGORIES)[number]) => {
          const found = expenseCategoryIds((await categories(db).toArray()).sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))).get(name);
          if (found) return found;
          const row: CategoryRow = { id: crypto.randomUUID(), name: name[0]!.toUpperCase() + name.slice(1), kind: "EXPENSE", position: FINANCE_CATEGORIES.indexOf(name), archived: false, createdAt: ctx.now(), rev: 1, updatedAt: ctx.now() };
          await categories(db).add(row);
          emit({ entityType: "finance-category", entityId: row.id, op: "create", payload: { ...row } });
          return row.id;
        };
        for (const rows of [plain(db), history(db)]) {
          for (const row of (await rows.toArray()) as TransactionRow[]) {
            const category = row.kind === "expense" && !row.categoryId && !row.billId;
            if ((row.accountId && !category) || (await ctx.rev(TX, row.id))) continue;
            await (rows as ReturnType<typeof plain>).put({
              ...row,
              accountId: row.accountId ?? (await walletId()),
              ...(category ? { categoryId: await categoryId(row.category ?? "other") } : {}),
            });
          }
        }
        // A correction posted as its own entry (the original was deleted elsewhere) replaces nothing on the server.
        for (const row of await plain(db).toArray()) {
          const target = row.replacesId;
          if (!target) continue;
          const own = await serverState(ctx, row.id);
          if (!own || own.data.replacesId) continue;
          const { replacesId: _replaces, rootId: _root, ...rest } = row;
          await plain(db).put(rest);
          const original = await history(db).get(target);
          if (original?.replacementId === row.id) {
            const { replacementId: _replacement, ...kept } = original;
            await history(db).put(kept);
          }
        }
        const paid = [...(await plain(db).toArray()), ...(await history(db).toArray())].filter((row) => row.billId);
        for (const bill of await bills(db).toArray())
          if (!bill.accountId && !(await ctx.rev(BILL, bill.id))) await bills(db).put({ ...bill, accountId: paid.find((row) => row.billId === bill.id)?.accountId ?? (await walletId()) });
        // The server posts a payment on the bill's account: an unsent one follows it.
        for (const row of paid) {
          const accountId = (await bills(db).get(row.billId!))?.accountId;
          if (!accountId || accountId === row.accountId || (await ctx.rev(TX, row.id))) continue;
          await (row.id && (await plain(db).get(row.id)) ? plain(db) : (history(db) as unknown as ReturnType<typeof plain>)).put({ ...row, accountId });
        }
      },
      [db.table("syncRecords")],
    );
    await correctKept(ctx);
    await planForgotten(ctx);
  },
};

// ── budgets and periods ────────────────────────────────────────────────────────────────────────────────────────

type BudgetFields = {
  name: string;
  currency: string;
  limit: string;
  categoryId: string | null;
  period: string;
  timezone: string;
  calendar: string;
  firstDayOfWeek: number;
  archived: boolean;
};

const budgetAdapter: EntityAdapter<BudgetFields> = {
  type: BUDGET,
  order: 106,
  space: "personal",
  tables: [TABLES.budgetDefs, TABLES.budgetPeriods],
  important: ["name", "limit", "categoryId", "archived"],
  text: [],
  outbox: { "finance-budget": (op) => [op.entityId] },
  listLocal: (ctx) => listKeys(ctx, TABLES.budgetDefs),
  async read(ctx, localId) {
    const row = await budgets(ctx.db).get(localId);
    if (!row) return null;
    const monthly = (await budgets(ctx.db).toArray()).filter((b) => b.currency === "IRR" && b.period === "MONTHLY" && b.calendar === "JALALI" && !b.categoryId);
    const requires = await oldestFirst(ctx, BUDGET, localId, monthly);
    if (row.categoryId) requires.push({ type: CATEGORY, localId: row.categoryId });
    // An archived budget takes no new period: its periods go first.
    if (row.archived && (await ctx.rev(BUDGET, localId))) for (const period of await periods(ctx.db).where("budgetId").equals(localId).toArray()) requires.push({ type: PERIOD, localId: period.id });
    return {
      fields: {
        name: row.name,
        currency: row.currency,
        limit: money(row.limit, row.currency),
        categoryId: await sid(ctx, CATEGORY, row.categoryId),
        period: row.period,
        timezone: row.timezone,
        calendar: row.calendar,
        firstDayOfWeek: row.firstDayOfWeek,
        archived: row.archived,
      },
      requires,
    };
  },
  toFields(_ctx, data) {
    const v = data as BudgetFields;
    return { name: v.name, currency: v.currency, limit: money(v.limit, v.currency), categoryId: v.categoryId, period: v.period, timezone: v.timezone, calendar: v.calendar, firstDayOfWeek: v.firstDayOfWeek, archived: v.archived };
  },
  command(_ctx, { desired, server }) {
    if (!desired) return null;
    if (!server) {
      const { archived: _archived, ...body } = desired;
      return { operation: "FINANCE_BUDGET_CREATE", baseRevision: 0, body };
    }
    const body = changed(desired, server, ["currency", "period", "timezone", "calendar", "firstDayOfWeek"]);
    return body ? { operation: "FINANCE_BUDGET_PATCH", body } : null;
  },
  async write(ctx, { localId, fields, data }) {
    const stored = await budgets(ctx.db).get(localId);
    await budgets(ctx.db).put({
      createdAt: Date.parse((data as { createdAt: string }).createdAt),
      ...stored,
      id: localId,
      name: fields.name,
      currency: fields.currency as BudgetDefRow["currency"],
      scale: currencyScale(fields.currency),
      limit: fields.limit,
      categoryId: (await lid(ctx, CATEGORY, fields.categoryId)) ?? null,
      period: fields.period as BudgetDefRow["period"],
      timezone: fields.timezone,
      calendar: fields.calendar as BudgetDefRow["calendar"],
      firstDayOfWeek: fields.firstDayOfWeek,
      archived: fields.archived,
      rev: (stored?.rev ?? 0) + 1,
      updatedAt: ctx.now(),
    });
  },
  remove: async (ctx, localId) => void (await budgets(ctx.db).delete(localId)),
};

type PeriodFields = {
  budgetId: string;
  startDate: string;
  endDate: string;
  currency: string;
  limit: string;
  categoryId: string | null;
  timezone: string;
  calendar: string;
  firstDayOfWeek: number;
};

const periodAdapter: EntityAdapter<PeriodFields> = {
  type: PERIOD,
  order: 105,
  space: "personal",
  tables: [TABLES.budgetPeriods, TABLES.budgetDefs],
  important: ["limit"],
  text: [],
  outbox: { "finance-budget-period": (op) => [op.entityId] },
  listLocal: (ctx) => listKeys(ctx, TABLES.budgetPeriods),
  /** One period per budget and start day: the server's is this device's unsent one. */
  async localIdOf(ctx, serverId, data) {
    const value = data as PeriodFields | null;
    if (!value || (await periods(ctx.db).get(serverId))) return null;
    const budgetId = await ctx.localId(BUDGET, value.budgetId);
    for (const row of await periods(ctx.db).where("budgetId").equals(budgetId).toArray())
      if (row.startDate === value.startDate && !(await ctx.rev(PERIOD, row.id))) return row.id;
    return null;
  },
  async merge(ctx, from) {
    await periods(ctx.db).delete(from);
  },
  async read(ctx, localId) {
    const row = await periods(ctx.db).get(localId);
    if (!row) return null;
    return {
      fields: {
        budgetId: await ctx.serverId(BUDGET, row.budgetId),
        startDate: row.startDate,
        endDate: row.endDate,
        currency: row.currency,
        limit: money(row.limit, row.currency),
        categoryId: await sid(ctx, CATEGORY, row.categoryId),
        timezone: row.timezone,
        calendar: row.calendar,
        firstDayOfWeek: row.firstDayOfWeek,
      },
      requires: [{ type: BUDGET, localId: row.budgetId }],
    };
  },
  toFields(_ctx, data) {
    const v = data as PeriodFields;
    return { budgetId: v.budgetId, startDate: v.startDate, endDate: v.endDate, currency: v.currency, limit: money(v.limit, v.currency), categoryId: v.categoryId, timezone: v.timezone, calendar: v.calendar, firstDayOfWeek: v.firstDayOfWeek };
  },
  async command(ctx, { localId, desired, server }) {
    if (!desired) return null;
    const row = await periods(ctx.db).get(localId);
    if (!row) return null;
    if (!server) {
      const budget = await budgets(ctx.db).get(row.budgetId);
      return {
        operation: "FINANCE_BUDGET_PERIOD_CREATE",
        parentId: desired.budgetId,
        baseRevision: await ctx.rev(BUDGET, row.budgetId),
        body: { date: desired.startDate, ...(budget?.period === "CUSTOM" ? { endDate: desired.endDate } : {}) },
      };
    }
    // Only the limit can change; the other terms are the server's snapshot of the budget.
    return desired.limit === server.limit ? null : { operation: "FINANCE_BUDGET_PERIOD_PATCH", parentId: desired.budgetId, body: { limit: desired.limit } };
  },
  async write(ctx, { localId, fields, data }) {
    const stored = await periods(ctx.db).get(localId);
    await periods(ctx.db).put({
      createdAt: Date.parse((data as { createdAt: string }).createdAt),
      ...stored,
      id: localId,
      budgetId: await ctx.localId(BUDGET, fields.budgetId),
      startDate: fields.startDate,
      endDate: fields.endDate,
      currency: fields.currency as BudgetPeriodRow["currency"],
      scale: currencyScale(fields.currency),
      limit: fields.limit,
      categoryId: (await lid(ctx, CATEGORY, fields.categoryId)) ?? null,
      timezone: fields.timezone,
      calendar: fields.calendar as BudgetPeriodRow["calendar"],
      firstDayOfWeek: fields.firstDayOfWeek,
      rev: (stored?.rev ?? 0) + 1,
      updatedAt: ctx.now(),
    });
  },
  remove: async (ctx, localId) => void (await periods(ctx.db).delete(localId)),
};

// ── bills ──────────────────────────────────────────────────────────────────────────────────────────────────────

type BillVersionFields = { effectiveFrom: string; name: string; amount: string; dueDay: string; repeat: Bill["repeat"]; archived: boolean };
type BillFields = { kind: Bill["kind"]; accountId: string | null; currency: string; versions: BillVersionFields[] };

const versionFields = (v: BillVersionFields, currency: string): BillVersionFields => ({
  effectiveFrom: v.effectiveFrom,
  name: v.name,
  amount: money(v.amount, currency),
  dueDay: v.dueDay,
  repeat: v.repeat ? repeatFromApi(repeatToApi(v.repeat)) : null,
  archived: v.archived,
});

/** Payments that must reach the server before the next version does: that version would change what they post. */
async function unsentPayments(ctx: AdapterCtx, billId: string, versions: BillVersionRow[]): Promise<Ref[]> {
  const sides = await billSides(ctx, billId);
  if (!sides) return [];
  const sent = held(sides.base, sides.local);
  const next = versions[sent];
  if (!next) return [];
  const out: Ref[] = [];
  for (const mark of await payments(ctx.db).where("billId").equals(billId).toArray()) {
    if (!mark.transactionId || next.effectiveFrom > mark.key || (mark.versionSeq ?? 0) > sent) continue;
    const paid = await recordOf(ctx, TX, mark.transactionId);
    // A payment that cannot go yet must not hold back the version it is waiting for.
    if (paid?.blocked || paid?.keptLocal || !(await billReady(ctx, mark))) continue;
    if ((await entryOf(ctx.db, mark.transactionId)) && (await unsent(ctx, mark.transactionId))) out.push({ type: TX, localId: mark.transactionId });
  }
  return out;
}

const billAdapter: EntityAdapter<BillFields> = {
  type: BILL,
  order: 107,
  space: "personal",
  tables: [TABLES.bills, TABLES.billVersions, TABLES.billPayments, TABLES.transactions, TABLES.history, TABLES.ledger],
  important: ["accountId", "versions"],
  text: [],
  outbox: { "finance-bill": (op) => [op.entityId] },
  listLocal: (ctx) => listKeys(ctx, TABLES.bills),
  async read(ctx, localId) {
    const row = await bills(ctx.db).get(localId);
    if (!row) return null;
    const versions = (await billVersions(ctx.db).where("billId").equals(localId).toArray()).sort((a, b) => a.seq - b.seq);
    return {
      fields: {
        kind: row.kind,
        accountId: await sid(ctx, ACCOUNT, row.accountId),
        currency: row.currency,
        versions: versions.map((v) => versionFields(v, row.currency)),
      },
      requires: [{ type: ACCOUNT, localId: row.accountId ?? PENDING }, ...(await unsentPayments(ctx, localId, versions))],
    };
  },
  toFields(_ctx, data) {
    const bill = data as {
      type: "INCOME" | "EXPENSE";
      accountId: string;
      currency: string;
      versions: { effectiveFrom: string; name: string; amount: string; dueDate: string; schedule: Parameters<typeof repeatFromApi>[0]; archived: boolean }[];
    };
    return {
      kind: bill.type === "INCOME" ? "income" : "expense",
      accountId: bill.accountId,
      currency: bill.currency,
      versions: bill.versions.map((v) => versionFields({ effectiveFrom: v.effectiveFrom, name: v.name, amount: v.amount, dueDay: v.dueDate, repeat: repeatFromApi(v.schedule), archived: v.archived }, bill.currency)),
    };
  },
  async command(ctx, { localId, desired, server, serverData }): Promise<Command | null> {
    if (!desired?.versions.length) return null;
    const schedule = (repeat: Bill["repeat"]) => (repeat ? repeatToApi(repeat) : null);
    if (!server) {
      const first = desired.versions[0]!;
      const row = await bills(ctx.db).get(localId);
      return {
        operation: "FINANCE_BILL_CREATE",
        baseRevision: 0,
        body: {
          name: first.name,
          accountId: desired.accountId,
          type: desired.kind === "income" ? "INCOME" : "EXPENSE",
          amount: first.amount,
          dueDate: first.dueDay,
          timezone: row?.timezone ?? getPlannerTimeZone(),
          schedule: schedule(first.repeat),
        },
      };
    }
    // One version per command, in the order made here. A date the server refuses (before the previous version, or with a payment on or after it) stays refused.
    const sent = held(server.versions, desired.versions);
    const next = desired.versions[sent];
    const last = server.versions.at(-1)!;
    if (!next) {
      // Everything made here is on the server, which also has another device's versions: they are taken in.
      if (server.versions.length > sent) await billAdapter.write(ctx, { localId, fields: server, data: serverData, scopeId: "" });
      return null;
    }
    const body: Record<string, unknown> = { effectiveFrom: next.effectiveFrom };
    if (next.name !== last.name) body.name = next.name;
    if (next.amount !== last.amount) body.amount = next.amount;
    if (next.dueDay !== last.dueDay) body.dueDate = next.dueDay;
    if (!same(next.repeat, last.repeat)) body.schedule = schedule(next.repeat);
    if (next.archived !== last.archived) body.archived = next.archived;
    if (Object.keys(body).length === 1) body.name = next.name;
    return { operation: "FINANCE_BILL_PATCH", body };
  },
  async write(ctx, { localId, fields, data }) {
    const stored = await bills(ctx.db).get(localId);
    const latest = fields.versions.at(-1)!;
    const count = fields.versions.length;
    const accountId = await lid(ctx, ACCOUNT, fields.accountId);
    const { categoryId: _category, ...kept } = stored ?? ({} as Partial<BillRow & BillExtras>);
    await bills(ctx.db).put({
      ...kept,
      id: localId,
      revision: count,
      name: latest.name,
      kind: fields.kind,
      amount: latest.amount,
      currency: fields.currency,
      dueDay: latest.dueDay,
      repeat: latest.repeat,
      archived: latest.archived,
      effectiveFrom: latest.effectiveFrom,
      rev: count,
      updatedAt: ctx.now(),
      ...(accountId ? { accountId } : {}),
      ...((data as { categoryId?: string | null }).categoryId ? { categoryId: await ctx.localId(CATEGORY, (data as { categoryId: string }).categoryId) } : {}),
      timezone: (data as { timezone: string }).timezone,
    });
    await billVersions(ctx.db).where("billId").equals(localId).delete();
    await billVersions(ctx.db).bulkPut(fields.versions.map((v, index) => ({ ...v, id: `${localId}:${index + 1}`, billId: localId, seq: index + 1, current: true, currency: fields.currency })));
  },
  async remove(ctx, localId) {
    await bills(ctx.db).delete(localId);
    await billVersions(ctx.db).where("billId").equals(localId).delete();
  },
};

// ── savings goals ──────────────────────────────────────────────────────────────────────────────────────────────

type SavingsFields = { name: string; currency: string; target: string; mode: "ACCOUNT" | "MANUAL"; accountId: string | null; manualAmount: string | null; archived: boolean };

const savingsFields = (v: SavingsFields): SavingsFields => ({
  name: v.name,
  currency: v.currency,
  target: money(v.target, v.currency),
  mode: v.mode,
  accountId: v.accountId,
  manualAmount: v.manualAmount === null ? null : money(v.manualAmount, v.currency),
  archived: v.archived,
});

const savingsAdapter: EntityAdapter<SavingsFields> = {
  type: SAVINGS,
  order: 108,
  space: "personal",
  tables: [TABLES.savings, TABLES.savingsVersions],
  important: ["name", "target", "accountId", "manualAmount", "archived"],
  text: [],
  outbox: { "finance-savings-goal": (op) => [op.entityId] },
  listLocal: (ctx) => listKeys(ctx, TABLES.savings),
  async read(ctx, localId) {
    const row = await savings(ctx.db).get(localId);
    if (!row) return null;
    const requires = await oldestFirst(ctx, SAVINGS, localId, (await savings(ctx.db).toArray()).filter((g) => g.currency === "IRR"));
    if (row.accountId) requires.push({ type: ACCOUNT, localId: row.accountId });
    return { fields: savingsFields({ ...row, accountId: await sid(ctx, ACCOUNT, row.accountId) }), requires };
  },
  toFields: (_ctx, data) => savingsFields(data as SavingsFields),
  command(_ctx, { desired, server }) {
    if (!desired) return null;
    if (!server) {
      const { archived: _archived, ...body } = desired;
      return { operation: "FINANCE_SAVINGS_CREATE", baseRevision: 0, body };
    }
    const body = changed(desired, server, ["currency", "mode", "accountId"]);
    return body ? { operation: "FINANCE_SAVINGS_PATCH", body } : null;
  },
  async write(ctx, { localId, fields, data }) {
    const server = data as { revision: number; revisionId: string; createdAt: string };
    const stored = await savings(ctx.db).get(localId);
    const row: SavingsRow = {
      createdAt: Date.parse(server.createdAt),
      ...stored,
      id: localId,
      revisionId: server.revisionId,
      name: fields.name,
      currency: fields.currency as SavingsRow["currency"],
      scale: currencyScale(fields.currency),
      target: fields.target,
      mode: fields.mode,
      accountId: (await lid(ctx, ACCOUNT, fields.accountId)) ?? null,
      manualAmount: fields.manualAmount,
      archived: fields.archived,
      rev: Math.max(server.revision, stored?.rev ?? 0),
      updatedAt: ctx.now(),
    };
    await savings(ctx.db).put(row);
    const { id, idem: _idem, ...rest } = row;
    await savingsVersions(ctx.db).put({ ...rest, id: row.revisionId, goalId: id });
  },
  remove: async (ctx, localId) => void (await savings(ctx.db).delete(localId)),
};

// ── savings history ──────────────────────────────────────────────────────────────────────────────────────────

type ServerVersion = { id: string; goalId: string; revision: number; name: string; currency: string; target: string; mode: string; accountId: string | null; manualAmount: string | null; archived: boolean; createdAt: string };
const VERSION = "SAVINGS_GOAL_VERSION";
const contentOf = (v: SavingsVersionRow) => JSON.stringify([v.name, v.currency, v.target, v.mode, v.accountId, v.manualAmount, v.archived]);
const isServerVersion = async (ctx: AdapterCtx, localId: string) => !!(await recordsTable(ctx.db).where("localKey").equals(joinKey(VERSION, localId)).first());

/** Versions of one goal made here and not yet paired with a server version of the same content. */
async function unsentVersions(ctx: AdapterCtx, goalId: string): Promise<{ mine: SavingsVersionRow[]; twins: [SavingsVersionRow, SavingsVersionRow][] }> {
  const rows = await savingsVersions(ctx.db).where("goalId").equals(goalId).toArray();
  const server: SavingsVersionRow[] = [];
  const local: SavingsVersionRow[] = [];
  for (const row of rows) (((await isServerVersion(ctx, row.id)) ? server : local) as SavingsVersionRow[]).push(row);
  const mine: SavingsVersionRow[] = [];
  const twins: [SavingsVersionRow, SavingsVersionRow][] = [];
  const free = [...server];
  for (const row of local) {
    const at = free.findIndex((v) => contentOf(v) === contentOf(row));
    // A version another device told about is not paired away: only rows with a local revision id are.
    if (at >= 0 && !(await recordsTable(ctx.db).where("localKey").equals(joinKey("CLIENT_RECORD", `SAVINGS_VERSION/${goalId}/${row.id}`)).first())) twins.push([row, free.splice(at, 1)[0]!]);
    else mine.push(row);
  }
  return { mine, twins };
}

/** Pull only: one record per version the server keeps. */
export const savingsHistoryAdapter: EntityAdapter<Record<string, never>> = {
  type: VERSION,
  order: 109,
  space: "personal",
  tables: [TABLES.savings, TABLES.savingsVersions, "syncRecords"],
  important: [],
  text: [],
  outbox: {},
  listLocal: async () => [],
  async read(ctx, localId) {
    if (await savingsVersions(ctx.db).get(localId)) return { fields: {} };
    return (await recordsTable(ctx.db).where("localKey").equals(joinKey(VERSION, localId)).first())?.base ? { fields: {} } : null;
  },
  toFields: () => ({}),
  command: () => null,
  async write(ctx, { localId, data }) {
    const v = data as ServerVersion;
    const goalId = (await lid(ctx, SAVINGS, v.goalId))!;
    const goal = await savings(ctx.db).get(goalId);
    if (!goal) return false;
    if (await savingsVersions(ctx.db).get(localId)) return;
    await savingsVersions(ctx.db).put({
      id: localId, goalId, revisionId: localId, name: v.name, currency: v.currency as SavingsVersionRow["currency"], scale: currencyScale(v.currency), target: v.target,
      mode: v.mode as SavingsVersionRow["mode"], accountId: (await lid(ctx, ACCOUNT, v.accountId)) ?? null, manualAmount: v.manualAmount, archived: v.archived,
      createdAt: goal.createdAt, rev: v.revision, updatedAt: ctx.now(),
    });
  },
  async remove(ctx, localId) {
    await savingsVersions(ctx.db).delete(localId);
  },
  /** A version made here that the server now holds under its own id is shown once. */
  async prepare(ctx) {
    await ctx.db.transaction("rw", [savings(ctx.db), savingsVersions(ctx.db), recordsTable(ctx.db)], async () => {
      for (const goal of await savings(ctx.db).toArray())
        for (const [local, server] of (await unsentVersions(ctx, goal.id)).twins) {
          if (goal.revisionId === local.id) await savings(ctx.db).put({ ...goal, revisionId: server.id });
          await savingsVersions(ctx.db).delete(local.id);
        }
    });
  },
};

export const financeAdapters: readonly AnyAdapter[] = [txAdapter, periodAdapter, budgetAdapter, billAdapter, savingsAdapter, categoryAdapter, accountAdapter];

// ── CLIENT_RECORD kinds: creation instants, and savings versions the server never saw ─────────────────────────

const STAMPED = [
  ["FINANCE_TRANSACTION", [TABLES.transactions, TABLES.history, TABLES.ledger]],
  [ACCOUNT, [TABLES.accounts]],
  ["FINANCE_BUDGET", [TABLES.budgetDefs]],
  [SAVINGS, [TABLES.savings]],
] as const;

type Stamped = { type: string; rows: { table: string; row: { id: string; createdAt?: number } }[] };
async function stampedRows(ctx: AdapterCtx, id: string): Promise<Stamped | null> {
  for (const [type, names] of STAMPED) {
    const rows: Stamped["rows"] = [];
    for (const table of names) {
      const row = (await ctx.db.table(table).get(id)) as { id: string; createdAt?: number } | undefined;
      if (row) rows.push({ table, row });
    }
    if (rows.length) return { type, rows };
  }
  return null;
}

const stampKind: RecordKind = {
  kind: "FINANCE",
  tables: [...STAMPED.flatMap(([, names]) => [...names]), TABLES.savingsVersions, "syncRecords"],
  shape: ["createdAt"],
  important: [],
  outbox: Object.fromEntries([
    ...["finance-account", "finance-transaction", "finance-ledger-entry", "finance-budget", "finance-savings-goal"].map((entity) => [entity, (op: { entityId: string }) => [op.entityId]] as const),
    ["finance-bill-payment", (op: { entityId: string; payload?: unknown }) => [(op.payload as { transactionId?: string } | undefined)?.transactionId ?? op.entityId]] as const,
  ]),
  pristine: async () => true,
  async keys(ctx) {
    const ids: string[] = [];
    for (const [, names] of STAMPED) for (const table of names) ids.push(...((await ctx.db.table(table).toCollection().primaryKeys()) as string[]));
    return spoken(ctx, stampKind, [...new Set(ids)]);
  },
  async key(ctx, target) {
    return ctx.serverId((await stampedRows(ctx, target))?.type ?? "FINANCE_TRANSACTION", target);
  },
  async target(ctx, key) {
    for (const [type] of STAMPED) {
      const record = await recordsTable(ctx.db).get(`${type}|${key}`);
      if (record) return record.localId;
    }
    return key;
  },
  async read(ctx, { target, base }) {
    const found = await stampedRows(ctx, target);
    if (!found) return agreedOnly(base);
    const server = await known<{ createdAt?: string }>(ctx, found.type, target);
    const createdAt = ownStamp(found.rows[0]!.row.createdAt, server?.createdAt);
    return say(["createdAt"], base, createdAt ? { createdAt } : {}, [{ type: found.type, localId: target }]);
  },
  async write(ctx, { target }, fields) {
    const found = await stampedRows(ctx, target);
    if (!found) return false;
    if (typeof fields.createdAt !== "string") return;
    const createdAt = Date.parse(fields.createdAt);
    for (const { table, row } of found.rows) if (row.createdAt !== createdAt) await ctx.db.table(table).put({ ...row, createdAt });
    if (found.type === SAVINGS) await savingsVersions(ctx.db).where("goalId").equals(target).modify({ createdAt });
  },
};

const VERSION_FIELDS = ["name", "currency", "target", "mode", "accountId", "manualAmount", "archived", "createdAt"] as const;

const versionKind: RecordKind = {
  kind: "SAVINGS_VERSION",
  tables: [TABLES.savings, TABLES.savingsVersions, TABLES.accounts, "syncRecords", "syncIds"],
  list: true,
  important: [],
  outbox: {},
  pristine: async () => true,
  async keys(ctx) {
    const out: string[] = [];
    for (const goal of await savings(ctx.db).toArray()) {
      // Only once the server's own versions are here can one be told apart from them.
      if (!(await recordsTable(ctx.db).where("localKey").equals(joinKey(VERSION, goal.revisionId)).first())) continue;
      for (const row of (await unsentVersions(ctx, goal.id)).mine) if (row.id !== goal.revisionId) out.push(`${goal.id}/${row.id}`);
    }
    return out;
  },
  key: (ctx, target) => ctx.serverId(SAVINGS, target),
  target: (ctx, key) => ctx.localId(SAVINGS, key),
  async read(ctx, { target, slot, base }) {
    const row = await savingsVersions(ctx.db).get(slot);
    if (!row) return agreedOnly(base);
    return {
      fields: {
        name: row.name, currency: row.currency, target: row.target, mode: row.mode, accountId: await sid(ctx, ACCOUNT, row.accountId),
        manualAmount: row.manualAmount, archived: row.archived, createdAt: new Date(row.createdAt).toISOString(),
      },
      requires: [{ type: SAVINGS, localId: target }],
    };
  },
  value: (fields) => Object.fromEntries(VERSION_FIELDS.map((name) => [name, fields[name] ?? null])),
  async write(ctx, { target, slot }, fields) {
    if (!(await savings(ctx.db).get(target))) return false;
    if (await savingsVersions(ctx.db).get(slot)) return;
    const f = fields as unknown as ServerVersion;
    await savingsVersions(ctx.db).put({
      id: slot, goalId: target, revisionId: slot, name: f.name, currency: f.currency as SavingsVersionRow["currency"], scale: currencyScale(f.currency), target: f.target,
      mode: f.mode as SavingsVersionRow["mode"], accountId: (await lid(ctx, ACCOUNT, f.accountId)) ?? null, manualAmount: f.manualAmount, archived: f.archived,
      createdAt: Date.parse(f.createdAt), rev: 1, updatedAt: ctx.now(),
    });
  },
};

export const financeKinds: readonly RecordKind[] = [stampKind, versionKind];
