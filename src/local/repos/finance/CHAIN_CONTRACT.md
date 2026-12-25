# Finance reverse/correct chain: contract for P16/P17 (Decision 2)

Mirrors the ONLINE adapter + Backend ledger (`api-finance-repository.ts` header; Backend `ledger.service.ts`
`reverseInside`/`correct`, `finance.repository.ts` `markReversed`/`history`). Backend unchanged.

## Online semantics mirrored
- Edit = `/correct`: original -> `state REVERSED` (rev + 1); a REVERSAL entry (`effect REVERSAL`, `originalId`, same type, negated
  postings, note null); a replacement (`effect POSTED`, `replacesId`) with a NEW id. The adapter returns the replacement (ids are NOT stable on edit).
- Delete = `/reverse` (the first two). Nothing is erased.
- Undo-of-delete = a plain add: a NEW posting with a new id (not an un-reverse).
- A second reverse/correct of an already REVERSED entry = 409 (here `RepositoryError("conflict")`); unknown id = 404 (`not-found`).

## Storage (local)
- `financeTransactions` = EFFECTIVE rows only (every live POSTED entry). Every total (month, summary, categories, balance, budgets,
  report, CSV/JSON export, insights) reads only this table (+ `financeLedger`), so superseded rows can never be counted.
- `financeTxHistory` (v6, additive, `id, rootId, day`) = `TxHistoryRow`: REVERSED originals (`effect POSTED, state REVERSED`, `rev` = original rev + 1,
  `reversalId`, `replacementId?`) and REVERSAL entries (`effect REVERSAL, state POSTED, originalId`; `amountRial`/`kind` are the ORIGINAL's,
  the posting sign is flipped by `effect`; no note, no capture link, keeps the account). `rootId` = the chain's first entry.
- Live-row bookkeeping fields (never in the UI `Transaction`): `replacesId` (a replacement), `rootId`, `restoredFromId` (Undo marker: the reversed id this posting was restored from).
- `tombstones` ("finance-transaction") are written only by pre-chain data; a legacy tombstone is still restored as before (same id, rev continues, tombstone removed).

## Ids and ledger DTOs
Edit: reversal id = first `ctx.newId()`, replacement = second (createdAt = now / now + 1). Delete: one new id (the reversal). Undo: one new id.
`getTransactions` lists live + history entries (like the Backend list); `getTransactionsById` resolves any entry;
`getTransactionsByIdHistory` runs the Backend `history()` walk (up via `originalId`/`replacesId`, down via `reversalId`/`replacementId`,
sorted createdAt,id). An untouched or legacy row is a chain of one.

## Outbox (entityType `finance-transaction` for all; every write = one atomic transaction)
Payloads keep the plain create shape `{...Transaction, currency:"IRR", amountRial}` plus the listed fields.

| action | ops in order |
|---|---|
| add | `[finance-account:create {Personal IRR ledger account, only when none is live}]`, then `create(id)` with `accountId` in the row (no chain fields) |
| edit | `update(original, baseRev = original rev)` + `{action:"correct", effect:"POSTED", state:"REVERSED", rootId, reversalId, replacementId}`; `create(reversal)` + `{effect:"REVERSAL", state:"POSTED", originalId, rootId}`; `create(replacement)` + `{effect:"POSTED", state:"POSTED", replacesId, rootId}` |
| delete | `update(original, baseRev)` + `{action:"reverse", effect, state:"REVERSED", rootId, reversalId, replacementId:null}`; `create(reversal)` |
| Undo of a delete | `create(new id)` + `{effect:"POSTED", state:"POSTED", restoredFromId}` (one op) |
| Undo of a legacy tombstoned row | `create(same id)`, plain (as rounds 1/2) |

P17 maps `update(action=correct|reverse)` + the following creates onto one `POST /transactions/{id}/correct|reverse` with `If-Match` = baseRev and
the replacement body; `restoredFromId` is local bookkeeping (online it is a plain `POST /transactions`).

## Invariants
1. Effect is never doubled or lost: original + reversal net to zero; exactly one live entry per chain (none after a delete).
2. Undo is idempotent: a live row with `restoredFromId === id` is returned with no write; a history row with it (restored, then deleted) = `conflict`;
   a CORRECTED original (has `replacementId`) = `conflict`; a REVERSAL id = `invalid`.
3. Two connections: the later writer finds the row missing from `financeTransactions` and the id in history -> `conflict` (409); one chain step only.
4. Legacy single rows (any rev) are chain roots with no rewrite; the first edit/delete moves them to history with `rootId = id`.
5. Exports/reports are effective-only (the Backend export also lists reversal postings): amounts and totals are identical, `postingCount` counts effective postings.
6. A replacement/restored row inherits the original's `accountId`/`sourceCaptureId` (a legacy account-less row stays account-less; new adds carry the oldest live IRR ledger account, see ADD_EXPENSE_TRACE.md); picking a category drops a catalog `categoryId`.
