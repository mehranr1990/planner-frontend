import type { Migration } from "../schema";
import { LOCAL_FILE_STORES } from "../../files/stores";

// P16 · local files + voice (metadata and bytes).
export const v13: Migration = { version: 13, stores: { ...LOCAL_FILE_STORES } };
