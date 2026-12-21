import { RecentlyDeletedScreen } from "@/features/recovery/recovery-screen";

// Localised from the preferences cookie, like every shell route: opt out of
// instant validation (see the root layout).
export const instant = false;

/** FND-1 · Recently deleted: the server's durable seven-day recovery directory. */
export default function Page() {
  return <RecentlyDeletedScreen />;
}
