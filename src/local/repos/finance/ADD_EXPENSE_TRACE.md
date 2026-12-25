# Add-expense: online path trace (Decision 4)

Question: does the REAL online Add-expense post with a finance (ledger) account attached?

Answer: YES at the wire, but the UI never chooses or sees it. The account is a finance LEDGER account (a wallet in the
`/api/v1/finance/accounts` table), not the login account. Local Add-expense stays account-less (see "Open owner decision").

## Chain (file:line, worktree `D:\New folder\planner-p14p15`)

1. Sheet: `src/features/finance/expense-sheet.tsx:57` `const add = useAddTransaction()`; submit builds
   `fields = { amountToman, category, day, title }` at `:95`; `:101` `add.mutateAsync({ ...fields, kind: "expense", time: null })`.
   No account field exists in the input (`TransactionInput` in `src/data/repositories.ts` has no `accountId`).
2. Hook: `src/data/queries.ts:692-693` `useAddTransaction` -> `repo.addTransaction(input)` (via `useFinanceMutation`).
3. Adapter (online): `src/data/api/api-finance-repository.ts:263` `addTransaction: add`; `:162` `add` -> `check` ->
   `client.request("post", "/api/v1/finance/transactions", ...)` with `body: await body(input)`;
   `:151` inside `body()`: `accountId: await accountId()`.
4. `accountId()` at `:70-74`: the oldest ACTIVE IRR account (`accounts()` `:65`, sorted by createdAt); if none, it POSTs a new
   account `{ name: "Personal", currency: "IRR" }` (`:73`). Header comment `:16`: "Account: the oldest active IRR account;
   the first write creates 'Personal'".
5. Posted payload: `{ accountId, amount (IRR string), occurredAt, timezone, localDate, note: "<title>\n<note>", type: "EXPENSE", categoryId }` (`:150-157`).
6. Add-toast Undo (`expense-sheet.tsx:106`) calls `remove.mutate(saved.id)` = `/reverse` (a reversal, not a delete).
   Other callers of the same adapter path (boundaries, untouched): `src/features/social/expenses/expense-form.tsx:200,207`
   (Social expense/prefill), `src/features/companies/reimbursements/reimbursements-screen.tsx:263`.

## Local today

`src/local/repos/finance/finance-repo.ts` `addTransaction` writes ONE `financeTransactions` row with NO `accountId`
(a posting on no account: it moves the wallet balance and the month, never an account's own balance;
`ledger-core.ts` shows it in the Ledger panel under the synthetic account `local-unassigned`).
Expenses made FROM A CAPTURE (`gap-ledger.ts`) do carry the account the person picked.

## Decision (coordinator, round 3): mirror online

Owner: "keep the existing online behaviour". Local `addTransaction` now attaches the oldest ACTIVE IRR finance LEDGER account
(createdAt, id) or creates "Personal" (IRR, scale 2) in the SAME transaction as the create. No chooser UI (online has none).
Ops: `[finance-account:create (only when created), finance-transaction:create]`. Two concurrent first adds create ONE account
(the read and the add are inside one Dexie transaction; tested across two connections). This is a finance ledger account, never the login account.
Legacy account-less rows stay untouched; edit/delete/undo inherit the row's account (none stays none).
