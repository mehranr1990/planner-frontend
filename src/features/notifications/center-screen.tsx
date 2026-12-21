"use client";

import { Check } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { EmptyState, ErrorState, LoadingState } from "@/components/feedback/state-views";
import { Button } from "@/components/ui/button";
import { PillGroup } from "@/components/ui/pills";
import { toast } from "@/components/ui/toast";
import { CENTER_SOURCE_KINDS, type CenterNotification, type CenterSourceKind } from "@/data/personal-services";
import { useMarkCenterRead, useNotificationCenter } from "@/data/personal-services-queries";
import { useRepositories } from "@/data/provider";
import { useRecoveryFormat } from "@/features/recovery/recovery-format";
import { useServiceFormat } from "@/features/personal-services/use-service-format";
import { cn } from "@/lib/cn";
import { centerDestination } from "./center-destination";

/*
 * FND-2 · Notification center (/notifications): the server's own aggregation of every feed the
 * person may read (GET /me/notification-center), newest first, one cursor. Filters are the
 * server's (unread, source). Read state is each source's own: "Mark read" appears only where an
 * existing read operation exists. The count is the server's and is shown as "at least N" when
 * the window was truncated; it is never presented as a global total. Manual reminders (a Team
 * lead's "Remind") arrive here as ordinary Team notices. No push or realtime is implied: the
 * list refreshes gently and on demand.
 */

type SourceFilter = "ALL" | CenterSourceKind;

export function NotificationCenterScreen() {
  const t = useTranslations("NotificationCenter");
  const [source, setSource] = useState<SourceFilter>("ALL");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const query = useNotificationCenter({ unread: unreadOnly || undefined, sourceKind: source === "ALL" ? undefined : source });
  const format = useRecoveryFormat();
  const pages = query.data?.pages ?? [];
  const items = pages.flatMap((page) => page.items);
  const last = pages.at(-1);
  const first = pages[0];

  return (
    <section aria-labelledby="notification-center" className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
      <div className="flex flex-col gap-1">
        <h1 id="notification-center" className="type-title text-fg">
          {t("title")}
        </h1>
        {first ? (
          <p className="text-sm text-fg-secondary" aria-live="polite">
            {first.truncated ? t("unreadAtLeast", { n: format.number(first.unreadCount) }) : t("unread", { n: format.number(first.unreadCount) })}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <PillGroup<SourceFilter>
          label={t("filter.source")}
          value={source}
          onValueChange={setSource}
          options={[{ value: "ALL", label: t("filter.all") }, ...CENTER_SOURCE_KINDS.map((kind) => ({ value: kind, label: t(`source.${kind}`) }))]}
        />
        <PillGroup<"all" | "unread">
          label={t("filter.state")}
          value={unreadOnly ? "unread" : "all"}
          onValueChange={(value) => setUnreadOnly(value === "unread")}
          options={[
            { value: "all", label: t("filter.everything") },
            { value: "unread", label: t("filter.unread") },
          ]}
        />
      </div>
      {first?.truncated ? <InlineAlert tone="info" title={t("truncated")} /> : null}
      {query.isPending ? <LoadingState label={t("loading")} /> : null}
      {query.isError ? <ErrorState title={t("loadFailed")} onRetry={() => void query.refetch()} /> : null}
      {query.data && items.length === 0 ? <EmptyState variant="card" title={unreadOnly ? t("emptyUnread") : t("empty")} description={t("emptyBody")} titleAs="h2" /> : null}
      {items.length > 0 ? (
        <ul className="flex flex-col gap-2" aria-label={t("list")}>
          {items.map((item) => (
            <CenterRow key={item.key} item={item} />
          ))}
        </ul>
      ) : null}
      {query.hasNextPage ? (
        <Button variant="secondary" className="self-center" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          {t("more")}
        </Button>
      ) : last && items.length > 0 ? (
        <p className="text-center text-xs font-medium text-fg-secondary">{last.truncated ? t("endTruncated") : t("end")}</p>
      ) : null}
    </section>
  );
}

function CenterRow({ item }: { item: CenterNotification }) {
  const t = useTranslations("NotificationCenter");
  const { notificationCenter } = useRepositories();
  const format = useServiceFormat();
  const mark = useMarkCenterRead();
  const href = centerDestination(item);
  const title = item.title ?? t("untitled");
  const canMark = notificationCenter.canMarkRead(item);
  const markRead = () => {
    if (!canMark) return;
    mark.mutate(item, { onError: () => toast({ title: t("readFailed"), tone: "danger" }) });
  };
  const label = (
    <bdi dir="auto" className={cn("block truncate text-sm", item.unread ? "font-bold text-fg" : "font-semibold text-fg-secondary")}>
      {title}
    </bdi>
  );
  return (
    <li className={cn("flex items-start gap-3 rounded-[22px] p-3 inset-ring inset-ring-outline", item.unread ? "bg-subtle" : "bg-surface")}>
      <span aria-hidden="true" className={cn("mt-1.5 size-2 shrink-0 rounded-full", item.unread ? "bg-scope-deep" : "bg-transparent")} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-xs font-bold tracking-[0.08em] text-fg-secondary uppercase">
          {t(`source.${item.sourceKind}`)}
          {item.sourceName ? <bdi> · {item.sourceName}</bdi> : null}
        </span>
        {href ? (
          <Link href={href} onClick={markRead} className="min-w-0 hover:underline">
            {label}
          </Link>
        ) : (
          label
        )}
        <span className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
          {item.at ? <span>{format.instant(item.at)}</span> : null}
          {item.actionRequired ? <span className="rounded-pill bg-warning-soft px-2 font-bold text-warning-text">{t("actionRequired")}</span> : null}
          {item.unread ? <span className="sr-only">{t("unreadState")}</span> : null}
        </span>
      </div>
      {canMark ? (
        <Button size="sm" variant="ghost" className="gap-1.5" disabled={mark.isPending} onClick={markRead}>
          <Check aria-hidden="true" className="size-4" />
          {t("markRead")}
        </Button>
      ) : null}
    </li>
  );
}
