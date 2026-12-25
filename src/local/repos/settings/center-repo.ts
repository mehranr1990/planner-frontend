import type { CenterNotification, NotificationCenterRepository, NotificationsRepository, PlannerNotification } from "@/data/personal-services";

/*
 * The central notification center, local: the only source on this device is Personal (reminder deliveries). Other
 * source kinds (Project, Team, Company, Social, Meeting, Conversation, Platform) come from the server / other people
 * and do not exist offline, so a filter on them is a truthful empty page.
 */
const toCenter = (item: PlannerNotification): CenterNotification => ({
  key: `notification:${item.id}`,
  id: item.id,
  resourceKind: "NOTIFICATION",
  resourceType: "notification",
  sourceKind: "PERSONAL",
  contextId: "local",
  spaceId: null,
  sourceName: null,
  title: item.title,
  revision: item.revision,
  state: item.read ? "READ" : "UNREAD",
  unread: !item.read,
  actionRequired: false,
  at: item.scheduledAt,
  communication: null,
});

export function createLocalNotificationCenterRepository(notifications: NotificationsRepository): NotificationCenterRepository {
  return {
    async list(query) {
      if (query.sourceKind && query.sourceKind !== "PERSONAL") return { items: [], next: null, unreadCount: 0, truncated: false };
      const all = await notifications.list("all");
      const items = all.filter((item) => !query.unread || !item.read).map(toCenter);
      return { items, next: null, unreadCount: all.filter((item) => !item.read).length, truncated: false };
    },
    canMarkRead: () => true,
    async markRead(item) {
      // Fresh revision: the listed one may be stale after another change.
      const current = await notifications.get(item.id);
      if (!current.read) await notifications.setRead(current, true);
    },
  };
}
