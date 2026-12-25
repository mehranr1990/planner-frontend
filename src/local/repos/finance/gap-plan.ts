import type { RequestInitFor } from "@/api/client";
import type { PersonalGapServices } from "@/data/api/api-personal-gap-services";
import { RepositoryError } from "@/data/repositories";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { commitFinance } from "./atomic";
import { isValidZone, periodDates } from "./dates";
import { amountUnits, budgetDto, cleanName, periodDto, readSnapshot, savingsDto, scaleOf, type FinanceSnapshot } from "./ledger-core";
import { checkRevision, guarded, idemKey, missing, nonEmptyPatch, page, refuse, wantArchived, type Header } from "./gap-util";
import { fromUnits } from "./money";
import { TABLES, type AccountRow, type BudgetDefRow, type BudgetPeriodRow, type CategoryRow, type SavingsRow, type SavingsVersionRow } from "./rows";

/*
 * Finance management, part 2: category budgets and their periods, savings goals and their versions (the Backend's
 * planning.service rules). A budget edit never moves a period that already exists; a savings edit (target, name,
 * manual amount, archive) is a new version, and `history` lists them. Every write: its rows + one op per entity.
 */

export function createPlanGap(db: LocalDb, ctx: LocalRepoContext) {
  const defs = () => db.table<BudgetDefRow, string>(TABLES.budgetDefs);
  const periods = () => db.table<BudgetPeriodRow, string>(TABLES.budgetPeriods);
  const categories = () => db.table<CategoryRow, string>(TABLES.categories);
  const accounts = () => db.table<AccountRow, string>(TABLES.accounts);
  const savings = () => db.table<SavingsRow, string>(TABLES.savings);
  const versions = () => db.table<SavingsVersionRow, string>(TABLES.savingsVersions);

  async function inTransaction<T>(read: (snapshot: FinanceSnapshot) => T | Promise<T>): Promise<T> {
    return db.transaction(
      "r",
      Object.values(TABLES).map((name) => db.table(name)),
      async () => read(await readSnapshot(db)),
    );
  }

  /** A budget's category must be a live EXPENSE category (or none). */
  async function expenseCategory(id: string | null | undefined): Promise<void> {
    if (!id) return;
    const category = await categories().get(id);
    if (!category) throw new RepositoryError("not-found", "No category");
    if (category.kind !== "EXPENSE" || category.archived) refuse("A budget needs a live expense category");
  }

  async function patchBudget(id: string, header: Header, body: { name?: string; limit?: string; categoryId?: string | null; archived?: boolean }) {
    nonEmptyPatch(body);
    return commitFinance(db, async (emit) => {
      const before = await defs().get(id);
      if (!before) throw new RepositoryError("not-found", "No budget");
      checkRevision(header, before.rev);
      if (body.categoryId !== undefined) await expenseCategory(body.categoryId);
      const next: BudgetDefRow = {
        ...before,
        name: body.name === undefined ? before.name : cleanName(body.name),
        limit: body.limit === undefined ? before.limit : fromUnits(amountUnits(body.limit, before.scale), before.scale),
        categoryId: body.categoryId === undefined ? before.categoryId : body.categoryId,
        archived: body.archived ?? before.archived,
        rev: before.rev + 1,
        updatedAt: ctx.clock(),
      };
      await defs().put(next);
      emit({ entityType: "finance-budget", entityId: id, op: "update", baseRev: before.rev, payload: { ...next } });
      return budgetDto(next);
    });
  }

  async function patchSavings(id: string, header: Header, body: { name?: string; target?: string; manualAmount?: string; archived?: boolean }) {
    nonEmptyPatch(body);
    return commitFinance(db, async (emit) => {
      const before = await savings().get(id);
      if (!before) throw new RepositoryError("not-found", "No savings goal");
      checkRevision(header, before.rev);
      if (body.manualAmount !== undefined && before.mode !== "MANUAL") refuse("Only a manual goal has a typed amount");
      const next: SavingsRow = {
        ...before,
        revisionId: ctx.newId(),
        name: body.name === undefined ? before.name : cleanName(body.name),
        target: body.target === undefined ? before.target : fromUnits(amountUnits(body.target, before.scale), before.scale),
        manualAmount: body.manualAmount === undefined ? before.manualAmount : fromUnits(amountUnits(body.manualAmount, before.scale, "nonnegative"), before.scale),
        archived: body.archived ?? before.archived,
        rev: before.rev + 1,
        updatedAt: ctx.clock(),
      };
      await savings().put(next);
      await versions().add(versionOf(next));
      emit({ entityType: "finance-savings-goal", entityId: id, op: "update", baseRev: before.rev, payload: { ...next } });
      return savingsDto({ ...next, goalId: id, current: true }, await readSnapshot(db));
    });
  }

  return {
    getBudgets: guarded(async (init: RequestInitFor<"/api/v1/finance/budgets", "get">) => {
      const archived = wantArchived(init.query);
      const list = (await defs().toArray())
        .filter((row) => row.archived === archived && (!init.query?.currency || row.currency === init.query.currency) && (!init.query?.categoryId || row.categoryId === init.query.categoryId))
        .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
      return page(list.map(budgetDto), init.query);
    }),

    getBudgetsById: guarded(async (init: RequestInitFor<"/api/v1/finance/budgets/{id}", "get">) => {
      const row = await defs().get(init.path.id);
      if (!row) throw missing();
      return budgetDto(row);
    }),

    createBudgets: guarded(async (init: RequestInitFor<"/api/v1/finance/budgets", "post">) => {
      const body = init.body;
      const key = idemKey(init.header);
      return commitFinance(db, async (emit) => {
        if (key) {
          const replay = (await defs().toArray()).find((row) => row.idem === key);
          if (replay) return budgetDto(replay);
        }
        const scale = scaleOf(body.currency);
        const limit = amountUnits(body.limit, scale);
        if (body.period !== "WEEKLY" && body.period !== "MONTHLY" && body.period !== "CUSTOM") refuse("Bad period");
        await expenseCategory(body.categoryId);
        const timezone = body.timezone ?? getPlannerTimeZone();
        if (!isValidZone(timezone)) refuse("Bad timezone");
        const firstDayOfWeek = body.firstDayOfWeek ?? 6;
        if (!Number.isInteger(firstDayOfWeek) || firstDayOfWeek < 0 || firstDayOfWeek > 6) refuse("Bad first day of week");
        const now = ctx.clock();
        const row: BudgetDefRow = {
          id: ctx.newId(),
          name: cleanName(body.name),
          currency: body.currency,
          scale,
          limit: fromUnits(limit, scale),
          categoryId: body.categoryId ?? null,
          period: body.period,
          timezone,
          calendar: body.calendar ?? "GREGORIAN",
          firstDayOfWeek,
          archived: false,
          createdAt: now,
          ...(key ? { idem: key } : {}),
          rev: 1,
          updatedAt: now,
        };
        await defs().add(row);
        emit({ entityType: "finance-budget", entityId: row.id, op: "create", payload: { ...row } });
        return budgetDto(row);
      });
    }),

    updateBudgetsById: guarded(async (init: RequestInitFor<"/api/v1/finance/budgets/{id}", "patch">) => patchBudget(init.path.id, init.header, init.body)),
    removeBudgetsById: guarded(async (init: RequestInitFor<"/api/v1/finance/budgets/{id}", "delete">) => patchBudget(init.path.id, init.header, { archived: true })),

    getBudgetsByIdPeriods: guarded(async (init: RequestInitFor<"/api/v1/finance/budgets/{id}/periods", "get">) =>
      inTransaction((snapshot) => {
        if (!snapshot.defs.some((row) => row.id === init.path.id)) throw missing();
        const list = snapshot.periods
          .filter((row) => row.budgetId === init.path.id)
          .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
        return page(
          list.map((row) => periodDto(row, snapshot)),
          init.query,
        );
      }),
    ),

    createBudgetsByIdPeriods: guarded(async (init: RequestInitFor<"/api/v1/finance/budgets/{id}/periods", "post">) => {
      const body = init.body;
      const key = idemKey(init.header);
      return commitFinance(db, async (emit) => {
        if (key) {
          const replay = (await periods().toArray()).find((row) => row.idem === key);
          if (replay) return periodDto(replay, await readSnapshot(db));
        }
        const budget = await defs().get(init.path.id);
        if (!budget) throw new RepositoryError("not-found", "No budget");
        checkRevision(init.header, budget.rev);
        if (budget.archived) throw new RepositoryError("conflict", "The budget is archived");
        if (budget.period !== "CUSTOM" && body.endDate !== undefined) refuse("Only a custom budget has an end date");
        let dates: { startDate: string; endDate: string };
        try {
          dates = periodDates(body.date, budget.period, budget.calendar, budget.firstDayOfWeek, body.endDate);
        } catch {
          return refuse("Bad period dates");
        }
        // One period per budget start day (the Backend's unique (budgetId, startDate)).
        const existing = await periods().where("budgetId").equals(budget.id).toArray();
        if (existing.some((row) => row.startDate === dates.startDate)) throw new RepositoryError("conflict", "That period exists");
        const now = ctx.clock();
        const row: BudgetPeriodRow = {
          id: ctx.newId(),
          budgetId: budget.id,
          ...dates,
          currency: budget.currency,
          scale: budget.scale,
          limit: budget.limit,
          categoryId: budget.categoryId,
          timezone: budget.timezone,
          calendar: budget.calendar,
          firstDayOfWeek: budget.firstDayOfWeek,
          createdAt: now,
          ...(key ? { idem: key } : {}),
          rev: 1,
          updatedAt: now,
        };
        await periods().add(row);
        emit({ entityType: "finance-budget-period", entityId: row.id, op: "create", payload: { ...row } });
        return periodDto(row, await readSnapshot(db));
      });
    }),

    updateBudgetsByIdPeriodsByPeriodId: guarded(async (init: RequestInitFor<"/api/v1/finance/budgets/{id}/periods/{periodId}", "patch">) =>
      commitFinance(db, async (emit) => {
        if (!(await defs().get(init.path.id))) throw new RepositoryError("not-found", "No budget");
        const before = await periods().get(init.path.periodId);
        if (!before) throw new RepositoryError("not-found", "No period");
        if (before.budgetId !== init.path.id) refuse("The period belongs to another budget");
        checkRevision(init.header, before.rev);
        const next: BudgetPeriodRow = { ...before, limit: fromUnits(amountUnits(init.body.limit, before.scale), before.scale), rev: before.rev + 1, updatedAt: ctx.clock() };
        await periods().put(next);
        emit({ entityType: "finance-budget-period", entityId: next.id, op: "update", baseRev: before.rev, payload: { ...next } });
        return periodDto(next, await readSnapshot(db));
      }),
    ),

    getSavingsGoals: guarded(async (init: RequestInitFor<"/api/v1/finance/savings-goals", "get">) =>
      inTransaction((snapshot) => {
        const archived = wantArchived(init.query);
        const list = snapshot.savings.filter((row) => row.archived === archived && (!init.query?.currency || row.currency === init.query.currency) && (!init.query?.accountId || row.accountId === init.query.accountId));
        return page(
          list.map((row) => savingsDto({ ...row, goalId: row.id, current: true }, snapshot)),
          init.query,
        );
      }),
    ),

    getSavingsGoalsById: guarded(async (init: RequestInitFor<"/api/v1/finance/savings-goals/{id}", "get">) =>
      inTransaction((snapshot) => {
        const row = snapshot.savings.find((item) => item.id === init.path.id);
        if (!row) throw missing();
        return savingsDto({ ...row, goalId: row.id, current: true }, snapshot);
      }),
    ),

    createSavingsGoals: guarded(async (init: RequestInitFor<"/api/v1/finance/savings-goals", "post">) => {
      const body = init.body;
      const key = idemKey(init.header);
      return commitFinance(db, async (emit) => {
        if (key) {
          const replay = (await savings().toArray()).find((row) => row.idem === key);
          if (replay) return savingsDto({ ...replay, goalId: replay.id, current: true }, await readSnapshot(db));
        }
        const scale = scaleOf(body.currency);
        const accountId = body.accountId ?? null;
        const manual = body.manualAmount ?? null;
        // MANUAL = a typed amount and no account; ACCOUNT = an account and no typed amount (the contract's refine).
        if (body.mode === "ACCOUNT" ? accountId === null || manual !== null : body.mode !== "MANUAL" || accountId !== null || manual === null) refuse("Mode and account/amount disagree");
        if (accountId) {
          const account = await accounts().get(accountId);
          if (!account) throw new RepositoryError("not-found", "No account");
          if (account.archived || account.currency !== body.currency) refuse("Pick a live account in the goal's currency");
        }
        const now = ctx.clock();
        const row: SavingsRow = {
          id: ctx.newId(),
          revisionId: ctx.newId(),
          name: cleanName(body.name),
          currency: body.currency,
          scale,
          target: fromUnits(amountUnits(body.target, scale), scale),
          mode: body.mode,
          accountId,
          manualAmount: manual === null ? null : fromUnits(amountUnits(manual, scale, "nonnegative"), scale),
          archived: false,
          createdAt: now,
          ...(key ? { idem: key } : {}),
          rev: 1,
          updatedAt: now,
        };
        await savings().add(row);
        await versions().add(versionOf(row));
        emit({ entityType: "finance-savings-goal", entityId: row.id, op: "create", payload: { ...row } });
        return savingsDto({ ...row, goalId: row.id, current: true }, await readSnapshot(db));
      });
    }),

    updateSavingsGoalsById: guarded(async (init: RequestInitFor<"/api/v1/finance/savings-goals/{id}", "patch">) => patchSavings(init.path.id, init.header, init.body)),
    removeSavingsGoalsById: guarded(async (init: RequestInitFor<"/api/v1/finance/savings-goals/{id}", "delete">) => patchSavings(init.path.id, init.header, { archived: true })),

    getSavingsGoalsByIdHistory: guarded(async (init: RequestInitFor<"/api/v1/finance/savings-goals/{id}/history", "get">) =>
      inTransaction((snapshot) => {
        const goal = snapshot.savings.find((item) => item.id === init.path.id);
        if (!goal) throw missing();
        return db
          .table<SavingsVersionRow, string>(TABLES.savingsVersions)
          .where("goalId")
          .equals(goal.id)
          .toArray()
          .then((rows) =>
            page(
              rows.sort((a, b) => a.rev - b.rev).map((row) => savingsDto({ ...row, goalId: goal.id, current: row.id === goal.revisionId }, snapshot)),
              init.query,
            ),
          );
      }),
    ),
  } satisfies Partial<PersonalGapServices["finance"]>;
}

function versionOf(row: SavingsRow): SavingsVersionRow {
  const { id, idem: _idem, ...rest } = row;
  return { ...rest, id: row.revisionId, goalId: id };
}
