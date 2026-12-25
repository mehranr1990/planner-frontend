"use client";

// The local notification bell. The shared NotificationsPopover also reads Team / Company / Messaging / invitation
// feeds, which do not exist on this device, so this one shows only what is true here: the Personal inbox (reminder
// deliveries, local read state) with the same row actions, a link to the center and to the notification settings.
import { Bell, BellOff, Check, X } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { EmptyState } from "@/components/feedback/state-views";
import { IconButton } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toast } from "@/components/ui/toast";
import { useNotificationAction, useNotificationInbox, useUnreadCount, type NotificationAction } from "@/data/personal-services-queries";
import { useServiceError } from "@/features/personal-services/service-error";
import { useServiceFormat } from "@/features/personal-services/use-service-format";

export function LocalNotificationsBell() {
  const t = useTranslations("Shell.notifications");
  const ts = useTranslations("Services.inbox");
  const format = useServiceFormat();
  const message = useServiceError();
  const [open, setOpen] = useState(false);
  const unread = useUnreadCount().data ?? 0;
  const inbox = useNotificationInbox("all", open);
  const action = useNotificationAction();
  const run = (next: NotificationAction) => action.mutate(next, { onError: (error) => toast({ title: message(error), tone: "danger" }) });
  const label = unread > 0 ? ts("labelWithCount", { count: unread, formatted: format.number(Math.min(unread, 99)) }) : t("label");
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <span data-local-notifications data-unread={unread} className="relative inline-flex">
        <PopoverTrigger asChild>
          <IconButton icon={Bell} label={label} />
        </PopoverTrigger>
      </span>
      <PopoverContent align="end" className="flex w-90 max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-card-sm p-3">
        <h2 className="px-1.5 pt-1 text-body font-bold">{t("title")}</h2>
        {inbox.data && inbox.data.length > 0 ? (
          <ul className="flex max-h-96 flex-col gap-1 overflow-y-auto" aria-busy={action.isPending}>
            {inbox.data.map((item) => (
              <li key={item.id} data-notification-id={item.id} className="flex items-start gap-2 rounded-row p-2">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <bdi dir="auto" className={item.read ? "block truncate text-sm font-semibold text-fg-secondary" : "block truncate text-sm font-bold text-fg"}>
                    {item.title}
                  </bdi>
                  {item.body ? <p dir="auto" className="line-clamp-2 text-xs text-fg-secondary">{item.body}</p> : null}
                  <span className="text-xs text-fg-muted">{format.instant(item.scheduledAt)}</span>
                </div>
                <IconButton size="sm" variant="ghost" icon={item.read ? BellOff : Check} label={item.read ? ts("markUnread") : ts("markRead")} disabled={action.isPending} onClick={() => run({ kind: "read", notification: item, read: !item.read })} />
                <IconButton size="sm" variant="ghost" icon={X} label={ts("dismiss")} disabled={action.isPending} onClick={() => run({ kind: "dismiss", notification: item })} />
              </li>
            ))}
          </ul>
        ) : inbox.data ? (
          <EmptyState title={t("emptyTitle")} description={t("emptyDescription")} variant="bare" />
        ) : null}
        <div className="flex items-center justify-between gap-2">
          <Link href="/personal/notifications" prefetch={false} onClick={() => setOpen(false)} className="rounded-pill px-2 py-1 text-xs font-semibold text-scope-deep hover:underline">
            {t("seeAll")}
          </Link>
          <Link href="/personal/settings#settings-notifications" prefetch={false} onClick={() => setOpen(false)} className="rounded-pill px-2 py-1 text-xs font-semibold text-fg-secondary hover:text-fg">
            {ts("settings")}
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}
