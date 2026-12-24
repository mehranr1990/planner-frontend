import { NotificationCenterScreen } from "@/features/notifications/center-screen";

// Localised from the preferences cookie, like every shell route: opt out of
// instant validation (see the root layout).
export const instant = false;

/** FND-2 · Notification center: the server's aggregation of every feed the person may read. */
export default function Page() {
  return <NotificationCenterScreen />;
}
