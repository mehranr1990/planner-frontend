import { AUTH_ROUTES, hardNavigate, signInHref } from "@/features/auth/navigation";
import { defaultUrlMode, isLocalTreeHref, localPathFor, type UrlMode } from "../routes/path";
import { clearDeclinedUser, markSignInStarted } from "./session-cache";

/*
 * Sign-in is the EXISTING online page (/sign-in). The online screen already returns to a safe same-origin
 * `next` path with a full document navigation (safeNextPath blocks //host and /\), and `/local/...` is such a
 * path, so no change to features/auth is needed: pass the local URL as `next`.
 */
export const LOCAL_HOME_LOGICAL = "/personal/tasks";

/** Where to come back to: the current local URL, or the local tasks screen when the current page is not local. */
export function localReturnTarget(currentHref: string, mode: UrlMode = defaultUrlMode()): string {
  return isLocalTreeHref(currentHref) ? currentHref : localPathFor(LOCAL_HOME_LOGICAL, mode);
}

export function localSignInHref(currentHref: string, mode: UrlMode = defaultUrlMode()): string {
  return signInHref(undefined, localReturnTarget(currentHref, mode));
}

/** Leaves for the sign-in page and returns to this local URL. Signing in uploads and copies nothing. */
export async function startLocalSignIn(): Promise<void> {
  // A fresh sign-in is the explicit moment to follow the account again (undo an earlier "keep this data").
  await clearDeclinedUser();
  await markSignInStarted(Date.now());
  hardNavigate(localSignInHref(window.location.pathname + window.location.search));
}

export { AUTH_ROUTES };
