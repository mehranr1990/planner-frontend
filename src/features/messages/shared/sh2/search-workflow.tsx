"use client";

import { Pin } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { PillGroup } from "@/components/ui/pills";
import { SearchField } from "@/components/ui/search-field";
import { Select, SelectItem } from "@/components/ui/select";
import { MessagingError } from "@/data/messaging-repositories";
import { useConversations } from "@/data/messaging-queries";
import { SEARCH_MIN_LENGTH, type SearchResultItem } from "@/data/shared/sh2";
import { useSh2Roster, useSh2Search, type SearchFilterState } from "@/data/shared/sh2-queries";
import { useMsgFormat } from "../../format";
import { channelsHref, messagesHref } from "../../paths";
import { ConversationTitle, SourceChip } from "../../visuals";
import { errorKey, highlightMatches } from "./sh2-shared";

/*
 * SH-2 · /messages/search over GET /api/v1/messaging/search. Only
 * conversations the caller is a current member of are searched (the server
 * skips the rest and never says which); results page by cursor ("Load more").
 * Filters: conversation, sender (a member of the chosen conversation), has
 * link, inclusive day range. Nothing here is cached beyond the visible page.
 */

const DEBOUNCE_MS = 350;
type Has = "any" | "link";

export function useDebounced<T>(value: T, delay = DEBOUNCE_MS): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setSettled(value), delay);
    return () => window.clearTimeout(id);
  }, [value, delay]);
  return settled;
}

export function SearchWorkflow() {
  const t = useTranslations("Msg.search");
  const tSh = useTranslations("SharedSh2.search");
  const tCommon = useTranslations("SharedSh2.common");
  const f = useMsgFormat();
  const params = useSearchParams();
  const [draft, setDraft] = useState("");
  const [conversationId, setConversationId] = useState<string>(params.get("in") ?? "any");
  const [sender, setSender] = useState("any");
  const [has, setHas] = useState<Has>("any");
  const [after, setAfter] = useState("");
  const [before, setBefore] = useState("");
  const conversations = useConversations("all");
  const roster = useSh2Roster(conversationId === "any" ? undefined : conversationId);

  const q = useDebounced(draft.trim());
  const tooShort = draft.trim().length > 0 && draft.trim().length < SEARCH_MIN_LENGTH;
  const badRange = Boolean(after && before && after > before);
  const filters: SearchFilterState = useMemo(
    () => ({
      q,
      ...(conversationId !== "any" ? { conversationId } : {}),
      ...(conversationId !== "any" && sender !== "any" ? { fromMemberId: sender } : {}),
      ...(has === "link" ? { has: "link" as const } : {}),
      ...(after ? { after } : {}),
      ...(before ? { before } : {}),
    }),
    [q, conversationId, sender, has, after, before],
  );
  const ready = q.length >= SEARCH_MIN_LENGTH && !badRange;
  const search = useSh2Search(filters, ready);
  const hits = useMemo(() => {
    const seen = new Set<string>();
    const list: SearchResultItem[] = [];
    for (const page of search.data?.pages ?? []) {
      for (const hit of page.items) {
        if (seen.has(hit.messageId)) continue;
        seen.add(hit.messageId);
        list.push(hit);
      }
    }
    return list;
  }, [search.data]);

  const refusedKind = search.error instanceof MessagingError ? search.error.code : null;
  const scopeTooLarge = refusedKind === "too-large";
  const conversationRefused = conversationId !== "any" && (refusedKind === "forbidden" || refusedKind === "not-found");
  const loadedOnce = search.data !== undefined;

  return (
    <div className="flex flex-col gap-4">
      <h1 className="type-display">{t("title")}</h1>
      <form method="post" role="search" className="flex flex-col gap-3 rounded-[28px] bg-surface p-4 shadow-island" onSubmit={(event) => event.preventDefault()}>
        <SearchField value={draft} onValueChange={setDraft} aria-label={t("label")} placeholder={t("placeholder")} aria-invalid={tooShort} />
        {tooShort ? (
          <p role="status" className="text-xs text-fg-secondary">
            {tSh("minLength", { min: f.number(SEARCH_MIN_LENGTH) })}
          </p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Select
            aria-label={t("in")}
            value={conversationId}
            onValueChange={(value) => {
              setConversationId(value);
              setSender("any");
            }}
          >
            <SelectItem value="any">{t("inAny")}</SelectItem>
            {(conversations.data ?? []).map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.kind === "channel" ? `# ${c.title}` : c.title}
              </SelectItem>
            ))}
          </Select>
          <div className="flex flex-col gap-1">
            <Select aria-label={tSh("senderLabel")} value={sender} onValueChange={setSender} disabled={conversationId === "any" || !roster.data}>
              <SelectItem value="any">{tSh("senderAny")}</SelectItem>
              {(roster.data ?? []).map((person) => (
                <SelectItem key={person.memberId} value={person.memberId}>
                  {person.you ? `${person.name || tCommon("you")} (${tCommon("you")})` : person.name || tCommon("unknownAuthor")}
                </SelectItem>
              ))}
            </Select>
            {conversationId === "any" ? <span className="text-xs text-fg-secondary">{tSh("conversationHint")}</span> : null}
            {roster.isPending && conversationId !== "any" && !roster.isError ? <span className="text-xs text-fg-secondary">{tSh("senderLoading")}</span> : null}
            {roster.isError ? <span className="text-xs text-fg-secondary">{tSh("senderRefused")}</span> : null}
          </div>
          <label className="flex flex-col gap-1 text-xs font-semibold">
            {t("after")}
            <Input type="date" value={after} max={before || undefined} onChange={(event) => setAfter(event.target.value)} dir="ltr" />
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold">
            {t("before")}
            <Input type="date" value={before} min={after || undefined} onChange={(event) => setBefore(event.target.value)} dir="ltr" />
          </label>
        </div>
        {badRange ? (
          <p role="alert" className="text-xs text-danger-text">
            {tSh("dateOrder")}
          </p>
        ) : null}
        <PillGroup<Has>
          label={t("has")}
          value={has}
          onValueChange={setHas}
          options={(["any", "link"] as const).map((value) => ({ value, label: t(`hasOptions.${value}`) }))}
        />
        <p className="text-xs text-fg-secondary">{t("scopeNote")}</p>
      </form>

      {!ready ? (
        <p className="rounded-[22px] bg-surface p-6 text-sm text-fg-secondary shadow-island">{tSh("hint", { min: f.number(SEARCH_MIN_LENGTH) })}</p>
      ) : search.isPending ? (
        <p role="status" className="rounded-[22px] bg-surface p-6 text-sm text-fg-secondary shadow-island">
          {tCommon("loading")}
        </p>
      ) : search.isError && !loadedOnce ? (
        <div role="alert" className="flex flex-col items-start gap-2 rounded-[22px] bg-surface p-6 shadow-island">
          <p className="text-sm">{scopeTooLarge ? tSh("scopeTooLarge") : conversationRefused ? tSh("conversationRefused") : tCommon(`errors.${errorKey(search.error)}`)}</p>
          {!scopeTooLarge && !conversationRefused ? (
            <Button size="sm" variant="secondary" onClick={() => void search.refetch()}>
              {tCommon("retry")}
            </Button>
          ) : null}
        </div>
      ) : hits.length === 0 ? (
        <p role="status" className="rounded-[22px] bg-surface p-6 text-sm text-fg-secondary shadow-island">
          {tSh("noResults")}
        </p>
      ) : (
        <section aria-label={tSh("results", { count: hits.length })} className="flex flex-col gap-2">
          <p className="text-xs font-bold text-fg-secondary" role="status">
            {tSh("results", { count: hits.length })}
          </p>
          <ul className="flex flex-col gap-2">
            {hits.map((hit) => (
              <li key={hit.messageId}>
                <ResultRow hit={hit} query={q} />
              </li>
            ))}
          </ul>
          {search.isFetchNextPageError ? (
            <p role="alert" className="text-xs text-danger-text">
              {tSh("moreFailed")}
            </p>
          ) : null}
          {search.hasNextPage ? (
            <Button variant="secondary" className="self-center" disabled={search.isFetchingNextPage} onClick={() => void search.fetchNextPage()}>
              {search.isFetchingNextPage ? tSh("loadingMore") : search.isFetchNextPageError ? tCommon("retry") : tSh("loadMore")}
            </Button>
          ) : (
            <p className="text-center text-xs text-fg-muted">{tSh("endOfResults")}</p>
          )}
        </section>
      )}
    </div>
  );
}

function ResultRow({ hit, query }: { hit: SearchResultItem; query: string }) {
  const tSh = useTranslations("SharedSh2.search");
  const tCommon = useTranslations("SharedSh2.common");
  const tMsg = useTranslations("Msg");
  const f = useMsgFormat();
  const href = `${hit.kind === "channel" ? channelsHref(hit.source, hit.conversationId) : messagesHref.conversation(hit.conversationId)}?m=${encodeURIComponent(hit.messageId)}`;
  return (
    <Link href={href} className="flex flex-col gap-1 rounded-[22px] bg-surface p-4 shadow-island hover:bg-subtle focus-visible:outline-2" aria-label={`${hit.conversationTitle} · ${tSh("open")}`}>
      <span className="flex flex-wrap items-center gap-2 text-xs">
        <ConversationTitle kind={hit.kind} title={hit.conversationTitle} className="font-bold" />
        {hit.kind === "channel" ? <SourceChip source={hit.source} /> : null}
        {hit.pinned ? (
          <span className="inline-flex items-center gap-1 text-fg-secondary">
            <Icon icon={Pin} size={12} />
            {tSh("pinned")}
          </span>
        ) : null}
        <span className="flex-1" />
        <span className="text-fg-muted">{f.listTime(hit.createdAt)}</span>
      </span>
      <bdi className="text-xs font-bold text-fg-secondary">{hit.mine ? tMsg("bubble.you") : hit.authorName || tMsg("bubble.deletedUser")}</bdi>
      {hit.state === "VISIBLE" && hit.text ? (
        <span dir="auto" className="line-clamp-3 break-words text-sm">
          {highlightMatches(hit.text, query)}
        </span>
      ) : (
        <span className="text-sm italic text-fg-secondary">{hit.state === "VISIBLE" ? tCommon("noText") : tSh(`state${hit.state}`)}</span>
      )}
    </Link>
  );
}
