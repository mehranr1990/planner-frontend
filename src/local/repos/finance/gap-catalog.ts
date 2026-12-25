import type { RequestInitFor } from "@/api/client";
import type { PersonalGapServices } from "@/data/api/api-personal-gap-services";
import { RepositoryError } from "@/data/repositories";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { commitFinance } from "./atomic";
import { isValidZone, localDateIn } from "./dates";
import { fromUnits } from "./money";
import { accountDto, amountUnits, categoryDto, cleanName, readSnapshot, scaleOf, type FinanceSnapshot } from "./ledger-core";
import { checkRevision, guarded, idemKey, missing, nonEmptyPatch, page, refuse, wantArchived, type Header } from "./gap-util";
import { TABLES, type AccountRow, type CategoryRow, type LedgerRow } from "./rows";

/*
 * Finance management, part 1: accounts and categories (the `finance.*Accounts*` / `finance.*Categories*` members of
 * personalGap). Create / edit / archive each write one row and one outbox op; creating an account with an opening
 * balance is the Backend's one transaction (account + ADJUSTMENT posting, two ops). Archive keeps ledger and history.
 */

export function createCatalogGap(db: LocalDb, ctx: LocalRepoContext) {
  const accounts = () => db.table<AccountRow, string>(TABLES.accounts);
  const categories = () => db.table<CategoryRow, string>(TABLES.categories);
  const ledger = () => db.table<LedgerRow, string>(TABLES.ledger);

  async function inTransaction<T>(read: (snapshot: FinanceSnapshot) => T): Promise<T> {
    return db.transaction(
      "r",
      Object.values(TABLES).map((name) => db.table(name)),
      async () => read(await readSnapshot(db)),
    );
  }

  async function patchAccount(id: string, header: Header, body: { name?: string; archived?: boolean }) {
    nonEmptyPatch(body);
    return commitFinance(db, async (emit) => {
      const before = await accounts().get(id);
      if (!before) throw new RepositoryError("not-found", "No account");
      checkRevision(header, before.rev);
      const next: AccountRow = { ...before, name: body.name === undefined ? before.name : cleanName(body.name), archived: body.archived ?? before.archived, rev: before.rev + 1, updatedAt: ctx.clock() };
      await accounts().put(next);
      emit({ entityType: "finance-account", entityId: id, op: "update", baseRev: before.rev, payload: { ...next } });
      return accountDto(next, await readSnapshot(db));
    });
  }

  async function patchCategory(id: string, header: Header, body: { name?: string; position?: number; archived?: boolean }) {
    nonEmptyPatch(body);
    return commitFinance(db, async (emit) => {
      const before = await categories().get(id);
      if (!before) throw new RepositoryError("not-found", "No category");
      checkRevision(header, before.rev);
      if (body.position !== undefined && (!Number.isInteger(body.position) || body.position < 0 || body.position > 9999)) refuse("Bad position");
      const next: CategoryRow = {
        ...before,
        name: body.name === undefined ? before.name : cleanName(body.name),
        position: body.position ?? before.position,
        archived: body.archived ?? before.archived,
        rev: before.rev + 1,
        updatedAt: ctx.clock(),
      };
      await categories().put(next);
      emit({ entityType: "finance-category", entityId: id, op: "update", baseRev: before.rev, payload: { ...next } });
      return categoryDto(next);
    });
  }

  return {
    getAccounts: guarded(async (init: RequestInitFor<"/api/v1/finance/accounts", "get">) =>
      inTransaction((snapshot) => {
        const archived = wantArchived(init.query);
        const list = snapshot.accounts.filter((row) => row.archived === archived && (!init.query?.currency || row.currency === init.query.currency));
        return page(
          list.map((row) => accountDto(row, snapshot)),
          init.query,
        );
      }),
    ),

    getAccountsById: guarded(async (init: RequestInitFor<"/api/v1/finance/accounts/{id}", "get">) =>
      inTransaction((snapshot) => {
        const row = snapshot.accounts.find((item) => item.id === init.path.id);
        if (!row) throw missing();
        return accountDto(row, snapshot);
      }),
    ),

    createAccounts: guarded(async (init: RequestInitFor<"/api/v1/finance/accounts", "post">) => {
      const body = init.body;
      const key = idemKey(init.header);
      return commitFinance(db, async (emit) => {
        if (key) {
          const replay = (await accounts().toArray()).find((row) => row.idem === key);
          if (replay) return accountDto(replay, await readSnapshot(db));
        }
        const name = cleanName(body.name);
        const scale = scaleOf(body.currency);
        const opening = body.opening;
        let adjustment: LedgerRow | null = null;
        const now = ctx.clock();
        const row: AccountRow = { id: ctx.newId(), name, currency: body.currency, scale, archived: false, createdAt: now, ...(key ? { idem: key } : {}), rev: 1, updatedAt: now };
        if (opening) {
          const units = amountUnits(opening.amount, scale);
          const timezone = opening.timezone ?? getPlannerTimeZone();
          if (!isValidZone(timezone)) refuse("Bad timezone");
          const occurredAt = opening.occurredAt ?? new Date(Date.parse(ctx.now())).toISOString();
          if (Date.parse(occurredAt) > Date.parse(ctx.now())) refuse("An opening balance cannot be in the future");
          adjustment = {
            id: ctx.newId(),
            type: "ADJUSTMENT",
            occurredAt,
            localDate: localDateIn(Date.parse(occurredAt), timezone),
            timezone,
            note: null,
            sourceCaptureId: null,
            postings: [{ id: ctx.newId(), accountId: row.id, currency: row.currency, scale, amount: fromUnits(opening.direction === "OUT" ? -units : units, scale), role: "ADJUSTMENT", categoryId: null }],
            exchangeRate: null,
            createdAt: now,
            rev: 1,
            updatedAt: now,
          };
        }
        await accounts().add(row);
        emit({ entityType: "finance-account", entityId: row.id, op: "create", payload: { ...row } });
        if (adjustment) {
          await ledger().add(adjustment);
          emit({ entityType: "finance-ledger-entry", entityId: adjustment.id, op: "create", payload: { ...adjustment } });
        }
        return accountDto(row, await readSnapshot(db));
      });
    }),

    updateAccountsById: guarded(async (init: RequestInitFor<"/api/v1/finance/accounts/{id}", "patch">) => patchAccount(init.path.id, init.header, init.body)),
    removeAccountsById: guarded(async (init: RequestInitFor<"/api/v1/finance/accounts/{id}", "delete">) => patchAccount(init.path.id, init.header, { archived: true })),

    getCategories: guarded(async (init: RequestInitFor<"/api/v1/finance/categories", "get">) => {
      const archived = wantArchived(init.query);
      const list = (await categories().toArray()).filter((row) => row.archived === archived).sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
      return page(list.map(categoryDto), init.query);
    }),

    getCategoriesById: guarded(async (init: RequestInitFor<"/api/v1/finance/categories/{id}", "get">) => {
      const row = await categories().get(init.path.id);
      if (!row) throw missing();
      return categoryDto(row);
    }),

    createCategories: guarded(async (init: RequestInitFor<"/api/v1/finance/categories", "post">) => {
      const body = init.body;
      const key = idemKey(init.header);
      return commitFinance(db, async (emit) => {
        if (key) {
          const replay = (await categories().toArray()).find((row) => row.idem === key);
          if (replay) return categoryDto(replay);
        }
        const position = body.position ?? 0;
        if (!Number.isInteger(position) || position < 0 || position > 9999) refuse("Bad position");
        if (body.kind !== "INCOME" && body.kind !== "EXPENSE") refuse("Bad kind");
        const now = ctx.clock();
        const row: CategoryRow = { id: ctx.newId(), name: cleanName(body.name), kind: body.kind, position, archived: false, createdAt: now, ...(key ? { idem: key } : {}), rev: 1, updatedAt: now };
        await categories().add(row);
        emit({ entityType: "finance-category", entityId: row.id, op: "create", payload: { ...row } });
        return categoryDto(row);
      });
    }),

    updateCategoriesById: guarded(async (init: RequestInitFor<"/api/v1/finance/categories/{id}", "patch">) => patchCategory(init.path.id, init.header, init.body)),
    removeCategoriesById: guarded(async (init: RequestInitFor<"/api/v1/finance/categories/{id}", "delete">) => patchCategory(init.path.id, init.header, { archived: true })),
  } satisfies Partial<PersonalGapServices["finance"]>;
}
