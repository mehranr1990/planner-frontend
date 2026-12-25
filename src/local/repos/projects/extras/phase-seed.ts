import type { LocalDb } from "../../../db";
import type { EmitOp } from "../../../db/atomic";
import { RepositoryError } from "@/data/repositories";
import type { LocalRepoContext } from "../../shared/context";
import { createRow, requireText, stamp } from "./common";
import { phasesTable, type PhaseRow } from "./rows";

// Lane A calls this from project create. No assertProjectWritable here: the create transaction owns the gate (the Project row is being written).
//  Runs INSIDE the caller's writeAtomic transaction;
// the caller lists db.table("projectPhases") in its table list (see PROJECT_EXTRAS_SEED_TABLES).
export interface PhaseSeed {
  id?: string;
  name: string;
  start?: string | null;
  end?: string | null;
}

export const PROJECT_EXTRAS_SEED_TABLES = (db: LocalDb) => [phasesTable(db)];

export async function seedPhasesInTx(
  db: LocalDb,
  ctx: LocalRepoContext,
  projectId: string,
  phases: readonly PhaseSeed[],
  emit: EmitOp,
): Promise<readonly { id: string; name: string }[]> {
  const table = phasesTable(db);
  const first = (await table.where("projectId").equals(projectId).count());
  const out: { id: string; name: string }[] = [];
  for (const [index, seed] of phases.entries()) {
    const name = requireText(seed.name, "Phase name");
    const start = seed.start ?? null;
    const end = seed.end ?? null;
    if (start && end && end < start) throw new RepositoryError("invalid", "End is before start");
    const row: PhaseRow = { id: seed.id ?? ctx.newId(), projectId, name, start, end, position: first + index, ...stamp(ctx) };
    await createRow(table, row, "projectPhase", emit);
    out.push({ id: row.id, name });
  }
  return out;
}
