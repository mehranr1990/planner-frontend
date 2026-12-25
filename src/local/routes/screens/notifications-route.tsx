"use client";

// The real notification center on local repositories: its only source here is Personal (reminder deliveries, see
// settings/center-repo.ts); filters on server-side sources are a truthful empty page.
import { NotificationCenterScreen } from "@/features/notifications/center-screen";

export default function NotificationsRoute() {
  return <NotificationCenterScreen />;
}
