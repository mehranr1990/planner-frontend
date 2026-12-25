import { RepositoryError } from "@/data/repositories";
import { ifMatch, type Header } from "../plan/calendar-gap";

export { bad, guarded, ifMatch, missing, page, stale } from "../plan/calendar-gap";
export type { Header, ListQuery, Page } from "../plan/calendar-gap";

/** `archived` defaults to false (active only), as the Backend lists do. */
export const wantArchived = (query: { archived?: string } | undefined): boolean => query?.archived === "true";

export const idemKey = (header: Header): string | undefined => header?.["Idempotency-Key"] ?? header?.["idempotency-key"];

/** If-Match against the stored rev: a stale tag is a conflict (409). */
export function checkRevision(header: Header, rev: number): void {
  if (ifMatch(header) !== rev) throw new RepositoryError("conflict", "Revision changed");
}

export const refuse = (message: string): never => {
  throw new RepositoryError("invalid", message);
};

export function nonEmptyPatch(body: object): void {
  if (Object.keys(body).length === 0) refuse("Nothing to change");
}

/** A new row of the same name is not an error (the Backend has no unique name); the seven UI category names just map to the first. */
export const clip = (value: string | null | undefined, max = 4000): string | null => {
  if (value === null || value === undefined) return null;
  if (value.length > max) refuse("Too long");
  return value;
};
