import type { ApiErrorEnvelope } from "@/api/errors";
import { ApiHttpError } from "@/api/errors";
import type { PersonalGapServices } from "@/data/api/api-personal-gap-services";
import type { LocalDb } from "../../db";
import { createLocalJournalRecords, createLocalNotesRepository } from "../../repos/notes";
import { unavailableRepository } from "../../repos/unavailable";
import type { LocalRepoContext } from "../../repos/shared/context";

/*
 * Scoped `personalGap` objects. Mount each ONLY around its own screen (notes-route.tsx, journal-route.tsx): other
 * screens treat a present `personalGap` as "live API" (command palette search, quick note, ...). Members the screen
 * does not call refuse (LocalUnavailableError), never fabricated; members it DOES call in normal use are either real
 * or answer an ApiHttpError that RuntimeError renders honestly (a plain refusal would show the generic "failed").
 */

/** The single cast: a Proxy stands in for the rest of the (large, API-shaped) service object. */
export function scopedPersonalGap(real: Record<string, unknown>): PersonalGapServices {
  return new Proxy(real, {
    get(target, prop) {
      if (typeof prop === "symbol" || prop === "then" || prop === "toJSON") return undefined;
      return prop in target ? target[prop] : (target[prop] = unavailableRepository<object>(prop));
    },
  }) as unknown as PersonalGapServices;
}

/**
 * Reporting a note to moderators (ReportAction in the note editor) is online-only by nature: a moderator is another
 * person on the server. RuntimeError renders FEATURE_DISABLED as "unavailable under the effective configuration"
 * (not as a failure); the route also shows an explicit offline notice next to the note (EN + FA).
 */
function onlineOnlyModeration() {
  const refuse = async (): Promise<never> => {
    throw new ApiHttpError(403, { error: { code: "FEATURE_DISABLED", message: "Reporting needs a connection", requestId: "local" } } as unknown as ApiErrorEnvelope, undefined);
  };
  return { getReasons: refuse, getReports: refuse, createReports: refuse };
}

/** Notes screen: notes + folders real, moderation (reporting) honestly unavailable, the rest refusing. */
export function createLocalPersonalGap(db: LocalDb, ctx: LocalRepoContext): PersonalGapServices {
  return scopedPersonalGap({ ...createLocalNotesRepository(db, ctx), moderation: onlineOnlyModeration() });
}

/** Journal screen ("Journal records" panel): journal records + mood records real, the rest refusing. */
export function createLocalJournalPersonalGap(db: LocalDb, ctx: LocalRepoContext): PersonalGapServices {
  return scopedPersonalGap({ ...createLocalJournalRecords(db, ctx) });
}
