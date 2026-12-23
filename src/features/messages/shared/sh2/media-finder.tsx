"use client";

import { Pin } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { PillGroup } from "@/components/ui/pills";
import { SearchField } from "@/components/ui/search-field";
import type { MediaEntry } from "@/data/shared/sh2";
import { useSh2Available, useSh2Media } from "@/data/shared/sh2-queries";
import { useMsgFormat } from "../../format";
import { errorKey, highlightMatches } from "./sh2-shared";
import { useDebounced } from "./search-workflow";

/*
 * SH-2 · Find media in one conversation (owner decision BL-09: pinned media
 * and media that mentions me are reachable in the conversation, no fake
 * projection). Text goes to GET .../media-search (caption + file name; min 1
 * character). "Pinned" and "Mentioning me" read the media timeline pages and
 * keep the entries whose `pinned` / `mentions` fields the SERVER returned for
 * my current access; the backend has no pinned/mention filter on media-search,
 * so the view says it works page by page and keeps scanning (bounded) until it
 * finds something or reaches the end.
 */

type Filter = "all" | "pinned" | "mentions";
const AUTO_SCAN_PAGES = 10;

const matchesFilter = (entry: MediaEntry, filter: Filter) => entry.kind === "MEDIA" && (filter === "all" || (filter === "pinned" ? entry.pinned : entry.mentionsMe));

/** Mount point for the conversation info panel: renders nothing in Mock Mode. */
export function Sh2MediaFinder({ conversationId, messageHref }: { conversationId: string; messageHref: (messageId: string) => string }) {
  const available = useSh2Available();
  if (!available) return null;
  return <MediaFinder conversationId={conversationId} messageHref={messageHref} />;
}

function MediaFinder({ conversationId, messageHref }: { conversationId: string; messageHref: (messageId: string) => string }) {
  const t = useTranslations("SharedSh2.media");
  const tCommon = useTranslations("SharedSh2.common");
  const [draft, setDraft] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const q = useDebounced(draft.trim());
  const active = q.length > 0 || filter !== "all";
  const media = useSh2Media(conversationId, q, active);
  const entries = useMemo(() => {
    const seen = new Set<string>();
    const list: MediaEntry[] = [];
    for (const page of media.data?.pages ?? []) {
      for (const entry of page.items) {
        if (seen.has(entry.id) || !matchesFilter(entry, filter)) continue;
        seen.add(entry.id);
        list.push(entry);
      }
    }
    return list;
  }, [media.data, filter]);
  const pages = media.data?.pages.length ?? 0;
  const scanning = active && filter !== "all" && entries.length === 0 && media.hasNextPage && pages < AUTO_SCAN_PAGES && !media.isError;
  const { fetchNextPage, isFetchingNextPage } = media;
  useEffect(() => {
    if (scanning && !isFetchingNextPage) void fetchNextPage();
  }, [scanning, isFetchingNextPage, fetchNextPage]);

  return (
    <section aria-label={t("title")} className="mt-3 flex flex-col gap-3 border-t border-hairline pt-3">
      <h3 className="text-sm font-bold">{t("title")}</h3>
      <SearchField value={draft} onValueChange={setDraft} aria-label={t("label")} placeholder={t("placeholder")} />
      <PillGroup<Filter>
        label={t("filterLabel")}
        value={filter}
        onValueChange={setFilter}
        options={[
          { value: "all", label: t("filterAll") },
          { value: "pinned", label: t("filterPinned") },
          { value: "mentions", label: t("filterMentions") },
        ]}
      />
      <p className="text-xs text-fg-secondary">{t("note")}</p>
      {!active ? (
        <p className="text-sm text-fg-secondary">{t("hintAll")}</p>
      ) : media.isPending ? (
        <p role="status" className="text-sm text-fg-secondary">
          {tCommon("loading")}
        </p>
      ) : media.isError && entries.length === 0 ? (
        <div role="alert" className="flex flex-col items-start gap-2">
          <p className="text-sm text-fg-secondary">{tCommon(`errors.${errorKey(media.error)}`)}</p>
          <Button size="sm" variant="secondary" onClick={() => void media.refetch()}>
            {tCommon("retry")}
          </Button>
        </div>
      ) : (
        <>
          {entries.length === 0 && !scanning && !media.isFetchingNextPage ? (
            <p role="status" className="text-sm text-fg-secondary">
              {filter === "pinned" ? t("emptyPinned") : filter === "mentions" ? t("emptyMentions") : t("empty")}
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {entries.map((entry) => (
                <li key={entry.id}>
                  <MediaRow entry={entry} query={q} href={messageHref(entry.id)} />
                </li>
              ))}
            </ul>
          )}
          {scanning || media.isFetchingNextPage ? (
            <p role="status" className="text-xs text-fg-secondary">
              {scanning ? t("scanning") : t("loadingMore")}
            </p>
          ) : null}
          {media.isFetchNextPageError ? (
            <p role="alert" className="text-xs text-danger-text">
              {tCommon(`errors.${errorKey(media.error)}`)}
            </p>
          ) : null}
          {media.hasNextPage && !scanning ? (
            <Button size="sm" variant="secondary" className="self-start" disabled={media.isFetchingNextPage} onClick={() => void media.fetchNextPage()}>
              {t("loadMore")}
            </Button>
          ) : !media.hasNextPage && entries.length > 0 ? (
            <p className="text-xs text-fg-muted">{t("end")}</p>
          ) : null}
        </>
      )}
    </section>
  );
}

function MediaRow({ entry, query, href }: { entry: MediaEntry; query: string; href: string }) {
  const t = useTranslations("SharedSh2.media");
  const tCommon = useTranslations("SharedSh2.common");
  const f = useMsgFormat();
  return (
    <Link href={href} className="flex flex-col gap-1 rounded-2xl p-2 text-sm hover:bg-subtle" aria-label={`${entry.mine ? tCommon("you") : entry.authorName} · ${t("open")}`}>
      <span className="flex flex-wrap items-center gap-2 text-xs text-fg-secondary">
        <bdi className="font-bold">{entry.mine ? tCommon("you") : entry.authorName || tCommon("unknownAuthor")}</bdi>
        <span>{f.listTime(entry.createdAt)}</span>
        {entry.pinned ? (
          <span className="inline-flex items-center gap-1">
            <Icon icon={Pin} size={12} />
            {t("pinned")}
          </span>
        ) : null}
        {entry.mentionsMe ? <span>{t("mentionsYou")}</span> : null}
      </span>
      {entry.state !== "VISIBLE" ? (
        <span className="text-xs italic text-fg-secondary">{t(`state${entry.state}`)}</span>
      ) : (
        <>
          {entry.attachments.map((a) => (
            <span key={a.id} dir="auto" className="flex flex-wrap items-center gap-2">
              <bdi className="font-semibold">{highlightMatches(a.filename, query)}</bdi>
              <span className="text-xs text-fg-secondary">
                {t(`kind_${a.kind}`)}
                {a.status !== "READY" ? ` · ${t(`status_${a.status}`)}` : ""}
              </span>
            </span>
          ))}
          <span dir="auto" className="break-words text-fg-secondary">
            {entry.text ? highlightMatches(entry.text, query) : t("noCaption")}
          </span>
        </>
      )}
    </Link>
  );
}
