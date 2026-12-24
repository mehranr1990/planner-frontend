// Pure URL mapping between the app's logical paths (/personal/tasks) and the URLs the local shell serves.
// prefix mode (default): /local/personal/tasks.  takeover mode (NEXT_PUBLIC_LOCAL_TAKEOVER=1): the same path.

export const LOCAL_PREFIX = "/local";
export const LOCAL_ENTRY = "/local-entry";
/** Logical roots the local tree answers; every other same-origin path belongs to the online app. */
export const MAPPED_ROOTS = ["/personal", "/projects"] as const;

export type UrlMode = "prefix" | "takeover";

export function defaultUrlMode(): UrlMode {
  return process.env.NEXT_PUBLIC_LOCAL_TAKEOVER === "1" ? "takeover" : "prefix";
}

export interface SplitHref {
  path: string;
  search: string;
  hash: string;
}

export function splitHref(href: string): SplitHref {
  const hashAt = href.indexOf("#");
  const hash = hashAt >= 0 ? href.slice(hashAt) : "";
  const rest = hashAt >= 0 ? href.slice(0, hashAt) : href;
  const searchAt = rest.indexOf("?");
  return { path: searchAt >= 0 ? rest.slice(0, searchAt) : rest, search: searchAt >= 0 ? rest.slice(searchAt) : "", hash };
}

const underRoot = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

export const isLocalPrefixed = (path: string) => underRoot(path, LOCAL_PREFIX);
export const isMappedRoot = (path: string) => MAPPED_ROOTS.some((root) => underRoot(path, root));

/** Does the local tree serve this (path-only or full) href? */
export function isLocalTreeHref(href: string): boolean {
  const { path } = splitHref(href);
  return isLocalPrefixed(path) || isMappedRoot(path);
}

/** `/personal/tasks/x?a=1#h` -> `/local/personal/tasks/x?a=1#h`; unchanged for local, takeover and foreign paths. */
export function localPathFor(href: string, mode: UrlMode = defaultUrlMode()): string {
  const { path, search, hash } = splitHref(href);
  if (isLocalPrefixed(path) || !isMappedRoot(path) || mode === "takeover") return href;
  return `${LOCAL_PREFIX}${path}${search}${hash}`;
}

/** The logical path behind a served pathname: `/local/personal/tasks` -> `/personal/tasks`; `/local` -> `/`. */
export function logicalPathFor(pathname: string): string {
  if (!isLocalPrefixed(pathname)) return pathname;
  const rest = pathname.slice(LOCAL_PREFIX.length);
  return rest === "" ? "/" : rest;
}

/** The inverse of localPathFor for full hrefs (search and hash kept). */
export function logicalHrefFor(href: string): string {
  const { path, search, hash } = splitHref(href);
  return `${logicalPathFor(path)}${search}${hash}`;
}

export interface ResolvedHref extends SplitHref {
  /** The URL to put in the address bar. */
  url: string;
  /** Logical path (route table input). */
  logical: string;
}

/** Resolves `href` against `base`; null for another origin, a non-http scheme or a path the local tree does not serve. */
export function resolveLocalHref(href: string, base: string, mode: UrlMode = defaultUrlMode()): ResolvedHref | null {
  let url: URL;
  let baseUrl: URL;
  try {
    baseUrl = new URL(base);
    url = new URL(href, baseUrl);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol) || url.origin !== baseUrl.origin) return null;
  if (!isLocalPrefixed(url.pathname) && !isMappedRoot(url.pathname)) return null;
  const served = localPathFor(`${url.pathname}${url.search}${url.hash}`, mode);
  const parts = splitHref(served);
  return { ...parts, url: served, logical: logicalPathFor(parts.path) };
}
