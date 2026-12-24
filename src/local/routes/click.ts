// Pure predicate for the capture-phase anchor interception (BINDING condition 2: no document load for local links).
import { resolveLocalHref, splitHref, type ResolvedHref, type UrlMode } from "./path";

export interface ClickLike {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export interface AnchorLike {
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
}

export type ClickDecision =
  | { kind: "navigate"; target: ResolvedHref }
  | { kind: "native" } // leave it to the browser / Next (new tab, download, hash jump, external, online page)
  ;

const NATIVE: ClickDecision = { kind: "native" };

export function decideClick(ev: ClickLike, a: AnchorLike, ctx: { currentUrl: string; mode?: UrlMode }): ClickDecision {
  if (ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return NATIVE;
  const href = a.getAttribute("href");
  if (!href) return NATIVE;
  const target = a.getAttribute("target");
  if (target && target !== "_self") return NATIVE;
  if (a.hasAttribute("download") || a.hasAttribute("data-local-ignore")) return NATIVE;
  if ((a.getAttribute("rel") ?? "").split(/\s+/).includes("external")) return NATIVE;
  const resolved = resolveLocalHref(href, ctx.currentUrl, ctx.mode);
  if (!resolved) return NATIVE;
  // Hash-only (same path and query): the browser scrolls, nothing to route.
  const here = splitHref(new URL(ctx.currentUrl).pathname + new URL(ctx.currentUrl).search);
  if (resolved.hash !== "" && resolved.path === here.path && resolved.search === here.search) return NATIVE;
  return { kind: "navigate", target: resolved };
}
