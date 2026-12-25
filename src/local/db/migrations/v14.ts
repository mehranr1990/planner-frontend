import type { Migration } from "../schema";
import { BACKUP_STORES } from "../../backup/stores";

// P16 · Backup/Restore bookkeeping (restore journal, device-local). v15 stays spare.
export const v14: Migration = { version: 14, stores: { ...BACKUP_STORES } };
