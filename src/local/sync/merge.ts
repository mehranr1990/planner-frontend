import type { Fields } from "./types";

/** Key-order independent equality of JSON values. */
export function canonical(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
    .join(",")}}`;
}

export const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);

export interface Merged {
  fields: Fields;
  /** Important / text fields both sides changed to different values. The merged value keeps the local one. */
  conflicts: string[];
}

/**
 * Field-wise three-way merge. Only-local-changed keeps local, only-remote-changed takes remote. Both changed:
 * important fields are reported (nothing is picked for the server), others keep the local (later applied) value.
 * Without a base (first link) every differing field counts as changed on both sides.
 */
export function merge3(base: Fields | null, local: Fields, remote: Fields, important: readonly string[]): Merged {
  const fields: Fields = {};
  const conflicts: string[] = [];
  for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    const l = local[key] ?? null;
    const r = remote[key] ?? null;
    if (same(l, r)) fields[key] = l;
    else if (base && key in base && same(base[key], l)) fields[key] = r;
    else if (base && key in base && same(base[key], r)) fields[key] = l;
    // Named only here (neither the agreed state nor the other side has the key at all): one side changed it.
    else if (base && !(key in base) && !(key in remote)) fields[key] = l;
    else {
      fields[key] = l;
      if (!base || !(key in base) || important.includes(key)) conflicts.push(key);
    }
  }
  return { fields, conflicts };
}
