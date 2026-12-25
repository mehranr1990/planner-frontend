import type { Repositories } from "@/data/repositories";
import type { LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { createLocalBillsRepository } from "./bills-repo";
import { createLocalFinanceRepository } from "./finance-repo";
import { createLocalFinanceReportsRepository } from "./reports-repo";

/** P15 Finance (transactions, monthly budget, bills with versions and payments, reports and export). */
export const FINANCE_SLOTS = ["finance", "bills", "financeReports"] as const;
export type FinanceSlots = Pick<Repositories, (typeof FINANCE_SLOTS)[number]>;

export function createFinanceSlots(db: LocalDb, ctx: LocalRepoContext): FinanceSlots {
  return {
    finance: createLocalFinanceRepository(db, ctx),
    bills: createLocalBillsRepository(db, ctx),
    financeReports: createLocalFinanceReportsRepository(db),
  };
}
