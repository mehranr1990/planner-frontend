// Acceptance-harness hooks (P13). Compiled in ONLY when the build sets NEXT_PUBLIC_P13_TEST_HOOKS=1 (the A/B
// acceptance builds); a normal build contains none of it. They let the Playwright harness act as "account A /
// account B" (profile activation + Focus storage scope) without a sign-in page.
import { setFocusScope } from "@/features/focus/focus-scope";
import { focusStore, pendingStore } from "@/features/focus/focus-store";
import { activateProfileForSession } from "@/local/repos";

export function installTestHooks() {
  if (process.env.NEXT_PUBLIC_P13_TEST_HOOKS !== "1" || typeof window === "undefined") return;
  (window as unknown as { __p13: unknown }).__p13 = {
    /** Pretend a session for `userId` (null = no account): activates that profile; takes effect on the next load. */
    activateAccount: (userId: string | null, syncEnabled = false) => activateProfileForSession(userId ? { userId } : null, { syncEnabled }),
    setFocusScope,
    focusStore,
    pendingStore,
  };
}
