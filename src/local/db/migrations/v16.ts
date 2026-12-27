import type { Migration } from "../schema";
import { SYNC_STORES } from "../../sync/stores";

// P18 · client sync engine bookkeeping. v17-v19 stay reserved.
export const v16: Migration = { version: 16, stores: { ...SYNC_STORES } };
