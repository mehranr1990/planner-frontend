import type { RequestInitFor } from "@/api/client";
import type { PersonalGapServices } from "@/data/api/api-personal-gap-services";
import { FINANCE_CATEGORIES } from "@/data/domain";
import { RepositoryError } from "@/data/repositories";
import { instantToClockTime } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { LocalDb } from "../../db";
import { effective, loadInbox, saveInbox } from "../capture/inbox-store";
import { inboxTable, type InboxRow } from "../capture/rows";
import type { LocalRepoContext } from "../shared/context";
import { commitFinance } from "./atomic";
import { isValidZone, localDateIn, validRange } from "./dates";
import { converted } from "./fx";
import { amountUnits, chainOf, ledgerDto, ledgerEntries, readSnapshot, type FinanceSnapshot } from "./ledger-core";
import { guarded, idemKey, missing, page, refuse } from "./gap-util";
import { fromUnits, unitsToToman } from "./money";
import { TABLES, type AccountRow, type CategoryRow, type LedgerRow, type PostingRow, type TransactionRow } from "./rows";

/*
 * Ledger / History panel and the two writes it offers: a bookkeeping transfer between two accounts and an expense
 * made from a capture. Rules are the Backend's ledger.service `build`: no future instants, localDate must be the
 * instant's date in its zone, archived accounts refuse (409), a transfer verifies (never derives) the rate and the
 * destination amount (HALF_UP). Nothing is created unless the person confirms; nothing is converted.
 */

const CAPTURE_STATE = { untriaged: "INBOX", snoozed: "SNOOZED", archived: "ARCHIVED", processed: "TRIAGED", dropped: "DROPPED" } as const;
const iso = (ms: number) => new Date(ms).toISOString();

export function createLedgerGap(db: LocalDb, ctx: LocalRepoContext) {
  const accounts = () => db.table<AccountRow, string>(TABLES.accounts);
  const categories = () => db.table<CategoryRow, string>(TABLES.categories);
  const ledger = () => db.table<LedgerRow, string>(TABLES.ledger);
  const simple = () => db.table<TransactionRow, string>(TABLES.transactions);

  async function inTransaction<T>(read: (snapshot: FinanceSnapshot) => T | Promise<T>): Promise<T> {
    return db.transaction(
      "r",
      Object.values(TABLES).map((name) => db.table(name)),
      async () => read(await readSnapshot(db)),
    );
  }

  async function liveAccount(id: string): Promise<AccountRow> {
    const account = await accounts().get(id);
    if (!account) throw new RepositoryError("not-found", "No account");
    if (account.archived) throw new RepositoryError("conflict", "The account is archived");
    return account;
  }

  async function expenseCategory(id: string | null | undefined): Promise<CategoryRow | null> {
    if (!id) return null;
    const category = await categories().get(id);
    if (!category) throw new RepositoryError("not-found", "No category");
    if (category.kind !== "EXPENSE" || category.archived) refuse("Pick a live expense category");
    return category;
  }

  /** The instant, zone and local date of a posting, validated as the Backend does. */
  function when(body: { occurredAt?: string; timezone?: string; localDate?: string }) {
    const timezone = body.timezone ?? getPlannerTimeZone();
    if (!isValidZone(timezone)) refuse("Bad timezone");
    const nowMs = Date.parse(ctx.now());
    const occurredAt = body.occurredAt ?? new Date(nowMs).toISOString();
    const at = Date.parse(occurredAt);
    if (Number.isNaN(at)) refuse("Bad instant");
    const localDate = localDateIn(at, timezone);
    if (at > nowMs || (body.localDate !== undefined && body.localDate !== localDate)) refuse("A transaction cannot be in the future, and its date must match its instant");
    return { timezone, occurredAt, localDate, at };
  }

  const note = (value: string | null | undefined): string | null => {
    if (value === null || value === undefined) return null;
    if (value.length > 4000) refuse("The note is too long");
    return value;
  };

  return {
    ledger: {
      getTransactions: guarded(async (init: RequestInitFor<"/api/v1/finance/transactions", "get">) =>
        inTransaction((snapshot) => {
          const query = init.query ?? {};
          // The Backend takes a range as a pair, end exclusive, at most 366 days.
          if ((query.from === undefined) !== (query.to === undefined)) refuse("from and to go together");
          if (query.from !== undefined && query.to !== undefined) {
            try {
              validRange(query.from, query.to);
            } catch {
              refuse("Bad range");
            }
          }
          const list = ledgerEntries(snapshot)
            .map((entry) => entry.dto)
            .filter(
              (tx) =>
                (query.from === undefined || (tx.localDate >= query.from && tx.localDate < query.to!)) &&
                (!query.type || tx.type === query.type) &&
                (!query.state || tx.state === query.state) &&
                (!query.accountId || tx.postings.some((p) => p.accountId === query.accountId)) &&
                (!query.categoryId || tx.postings.some((p) => p.categoryId === query.categoryId)) &&
                (!query.currency || tx.postings.some((p) => p.currency === query.currency)),
            );
          return page(list, query);
        }),
      ),

      getTransactionsById: guarded(async (init: RequestInitFor<"/api/v1/finance/transactions/{id}", "get">) =>
        inTransaction((snapshot) => {
          const found = ledgerEntries(snapshot).find((entry) => entry.id === init.path.id);
          if (!found) throw missing();
          return found.dto;
        }),
      ),

      // The reverse/correct chain the Backend's history() walks (an untouched or legacy row is a chain of one).
      getTransactionsByIdHistory: guarded(async (init: RequestInitFor<"/api/v1/finance/transactions/{id}/history", "get">) =>
        inTransaction((snapshot) => {
          const chain = chainOf(snapshot, init.path.id);
          if (!chain) throw missing();
          return page(chain, init.query);
        }),
      ),

      createTransfers: guarded(async (init: RequestInitFor<"/api/v1/finance/transfers", "post">) => {
        const body = init.body;
        const key = idemKey(init.header);
        return commitFinance(db, async (emit) => {
          if (key) {
            const replay = (await ledger().toArray()).find((row) => row.idem === key);
            if (replay) return ledgerDto(replay);
          }
          if (body.sourceAccountId === body.destinationAccountId) refuse("A transfer needs two accounts");
          const time = when(body);
          const from = await liveAccount(body.sourceAccountId);
          const to = await liveAccount(body.destinationAccountId);
          const source = amountUnits(body.sourceAmount, from.scale);
          const destination = amountUnits(body.destinationAmount, to.scale);
          let exchangeRate: LedgerRow["exchangeRate"] = null;
          if (from.currency === to.currency) {
            if (source !== destination || body.rate !== undefined || body.conversionDate !== undefined) refuse("Same-currency transfers move the same amount and take no rate");
          } else {
            const { rate, conversionDate } = body;
            if (rate === undefined || conversionDate === undefined || conversionDate > time.localDate) return refuse("A cross-currency transfer needs a rate and a conversion date");
            let expected: bigint;
            try {
              expected = converted(source, from.scale, to.scale, rate);
            } catch {
              return refuse("Bad rate");
            }
            if (expected <= 0n || expected !== destination) refuse("The destination amount does not match the rate");
            exchangeRate = { sourceCurrency: from.currency, destinationCurrency: to.currency, rate, conversionDate, rounding: "HALF_UP" };
          }
          const postings: PostingRow[] = [
            { id: ctx.newId(), accountId: from.id, currency: from.currency, scale: from.scale, amount: fromUnits(-source, from.scale), role: "TRANSFER_OUT", categoryId: null },
            { id: ctx.newId(), accountId: to.id, currency: to.currency, scale: to.scale, amount: fromUnits(destination, to.scale), role: "TRANSFER_IN", categoryId: null },
          ];
          if (body.fee) {
            const category = await expenseCategory(body.fee.categoryId);
            postings.push({ id: ctx.newId(), accountId: from.id, currency: from.currency, scale: from.scale, amount: fromUnits(-amountUnits(body.fee.amount, from.scale), from.scale), role: "FEE", categoryId: category?.id ?? null });
          }
          const nowMs = ctx.clock();
          const row: LedgerRow = {
            id: ctx.newId(),
            type: "TRANSFER",
            occurredAt: time.occurredAt,
            localDate: time.localDate,
            timezone: time.timezone,
            note: note(body.note),
            sourceCaptureId: null,
            postings,
            exchangeRate,
            createdAt: nowMs,
            ...(key ? { idem: key } : {}),
            rev: 1,
            updatedAt: nowMs,
          };
          await ledger().add(row);
          emit({ entityType: "finance-ledger-entry", entityId: row.id, op: "create", payload: { ...row } });
          return ledgerDto(row);
        });
      }),

      /**
       * An EXPENSE made from an INBOX capture, only when the person confirms. The expense (a plain row for an IRR
       * account, a ledger row otherwise) and the capture's processed marker commit together: a stale capture
       * revision or an already-processed capture refuses (409) and writes nothing.
       */
      createTransactionsFromCapture: guarded(async (init: RequestInitFor<"/api/v1/finance/transactions/from-capture", "post">) => {
        const body = init.body;
        const key = idemKey(init.header);
        return commitFinance(
          db,
          async (emit) => {
            const [{ stored, view }] = await loadInbox(db, ctx, [body.captureId]);
            if (key) {
              const replay = [...(await simple().toArray()), ...(await ledger().toArray()), ...(await db.table<TransactionRow, string>(TABLES.history).toArray())].find((row) => row.idem === key);
              if (replay) {
                const snapshot = await readSnapshot(db);
                const found = ledgerEntries(snapshot).find((entry) => entry.id === replay.id)!;
                return { id: found.id, revision: found.dto.revision, captureId: stored.id, captureRevision: stored.rev, transaction: found.dto };
              }
            }
            if (view.state !== "untriaged" || stored.rev !== body.captureRevision) throw new RepositoryError("conflict", "The capture changed; reload before saving");
            const expense = body.expense;
            const time = when(expense);
            const account = await liveAccount(expense.accountId);
            const units = amountUnits(expense.amount, account.scale);
            const category = await expenseCategory(expense.categoryId);
            const text = note(expense.note);
            const nowMs = ctx.clock();
            let id: string;
            if (account.currency === "IRR") {
              // A plain expense row carrying the account: it is in the month, the Transactions panel and the account's balance.
              const lines = (text ?? "").trim().split("\n");
              const first = lines[0]!.trim() || view.text.trim().split("\n")[0]!.trim();
              const rest = lines.slice(1).join("\n").trim();
              const name = category?.name.trim().toLowerCase() ?? "";
              const planner = time.timezone === getPlannerTimeZone();
              const clock = planner ? instantToClockTime(time.occurredAt) : "00:00";
              const row: TransactionRow = {
                id: ctx.newId(),
                kind: "expense",
                amountToman: unitsToToman(units),
                amountRial: fromUnits(units, account.scale),
                category: (FINANCE_CATEGORIES as readonly string[]).includes(name) ? (name as TransactionRow["category"]) : "other",
                title: first,
                day: time.localDate,
                time: clock === "00:00" ? null : clock,
                ...(rest ? { note: rest } : {}),
                accountId: account.id,
                ...(category ? { categoryId: category.id } : {}),
                sourceCaptureId: stored.id,
                createdAt: nowMs,
                ...(key ? { idem: key } : {}),
                rev: 1,
                updatedAt: nowMs,
              };
              if (`${row.title}\n${row.note ?? ""}`.length > 4000) refuse("The note is too long");
              await simple().add(row);
              emit({ entityType: "finance-transaction", entityId: row.id, op: "create", payload: { ...row, currency: "IRR" } });
              id = row.id;
            } else {
              const row: LedgerRow = {
                id: ctx.newId(),
                type: "EXPENSE",
                occurredAt: time.occurredAt,
                localDate: time.localDate,
                timezone: time.timezone,
                note: text,
                sourceCaptureId: stored.id,
                postings: [{ id: ctx.newId(), accountId: account.id, currency: account.currency, scale: account.scale, amount: fromUnits(-units, account.scale), role: "EXPENSE", categoryId: category?.id ?? null }],
                exchangeRate: null,
                createdAt: nowMs,
                ...(key ? { idem: key } : {}),
                rev: 1,
                updatedAt: nowMs,
              };
              await ledger().add(row);
              emit({ entityType: "finance-ledger-entry", entityId: row.id, op: "create", payload: { ...row } });
              id = row.id;
            }
            view.state = "processed";
            view.destinationId = id;
            delete view.snoozedUntil;
            delete view.backFromSnooze;
            await saveInbox(db, ctx, emit, stored, view);
            const snapshot = await readSnapshot(db);
            const dto = ledgerEntries(snapshot).find((entry) => entry.id === id)!.dto;
            return { id, revision: dto.revision, captureId: stored.id, captureRevision: stored.rev + 1, transaction: dto };
          },
          [inboxTable(db)],
        );
      }),
    },

    captures: {
      getAll: guarded(async (init: RequestInitFor<"/api/v1/capture", "get">) => {
        const nowMs = Date.parse(ctx.now());
        const rows = (await inboxTable(db).toArray()).map((row) => effective(row, nowMs));
        const list = rows
          .filter((row) => !init.query?.state || CAPTURE_STATE[row.state] === init.query.state)
          .sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt) || b.seq - a.seq);
        return page(list.map(captureDto), init.query);
      }),

      getById: guarded(async (init: RequestInitFor<"/api/v1/capture/{id}", "get">) => {
        const row = await inboxTable(db).get(init.path.id);
        if (!row) throw missing();
        return captureDto(effective(row, Date.parse(ctx.now())));
      }),
    },
  } satisfies { ledger: Partial<PersonalGapServices["finance"]>; captures: Partial<PersonalGapServices["captures"]> };
}

function captureDto(row: InboxRow) {
  return {
    id: row.id,
    spaceId: "local",
    createdByUserId: "local",
    revision: row.rev,
    type: "DRAFT" as const,
    text: row.text,
    voiceFileId: null,
    state: CAPTURE_STATE[row.state],
    origin: row.origin ?? null,
    snoozedUntil: row.snoozedUntil ? new Date(row.snoozedUntil).toISOString() : null,
    targetTaskId: row.taskId ?? null,
    targetNoteId: null,
    targetJournalId: null,
    targetHabitEntryId: null,
    targetHabitId: null,
    createdAt: new Date(row.capturedAt).toISOString(),
    updatedAt: iso(row.updatedAt),
  };
}
