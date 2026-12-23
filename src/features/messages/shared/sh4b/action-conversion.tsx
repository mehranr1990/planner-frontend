"use client";

import { ListChecks } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRef, useState } from "react";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { toast } from "@/components/ui/toast";
import type { ActionItem, MeetingDetail } from "@/data/messaging-domain";
import { toSh4bError, type ActionTaskLink, type ConvertResult, type Sh4bError } from "@/data/shared/sh4b";
import { useActionStates, useConversionDestination, useConvertActions, useSetRelease, useSh4b, type ActionState } from "@/data/shared/sh4b-queries";
import { projectHref, teamHref } from "@/features/navigation/contexts";
import { useSh4bErrorText } from "./agenda-history";

/*
 * SH-4b · Action items of a FINAL minutes version → tasks in the meeting's own source workspace (Project / Team).
 *  - the destination's `task.create` is checked BEFORE any request creates anything (the server re-checks);
 *  - an item is converted once: a stable Idempotency-Key per item, buttons disabled while pending, an item that already
 *    has a task shows "Converted" with the link and is never sent again;
 *  - several items give per-item results; "Retry failed" sends only the items that failed / were not attempted.
 */

export function taskHref(meeting: Pick<MeetingDetail, "source">, taskId: string): string | null {
  const { kind, workspaceId } = meeting.source;
  if (!workspaceId) return null;
  if (kind === "project") return `${projectHref(workspaceId, "tasks")}/${encodeURIComponent(taskId)}`;
  if (kind === "team") return `${teamHref(workspaceId, "work")}/${encodeURIComponent(taskId)}`;
  return null;
}

/** The conversion applies to Project / Team meetings; Personal keeps the existing "Make task" path. */
export const convertsHere = (meeting: Pick<MeetingDetail, "source">) => meeting.source.kind === "project" || meeting.source.kind === "team";

export function reasonKey(error: Sh4bError): "not-released" | "destination" | "forbidden" | "notFound" | "conflict" | "invalid" | "rateLimited" | "unavailable" | "unknown" {
  if (error.reason === "not-released") return "not-released";
  if (error.reason.startsWith("destination-")) return "destination";
  if (error.kind === "forbidden") return "forbidden";
  if (error.kind === "not-found") return "notFound";
  if (error.kind === "rate-limited") return "rateLimited";
  if (error.kind === "conflict" || error.kind === "invalid" || error.kind === "unavailable") return error.kind;
  return "unknown";
}

export function ActionConversionPanel({ meeting, items }: { meeting: MeetingDetail; items: readonly ActionItem[] }) {
  const t = useTranslations("SharedSh4b.convert");
  const sh = useSh4b();
  const errorText = useSh4bErrorText();
  const destination = useConversionDestination(meeting.id, items.length > 0);
  const states = useActionStates(
    meeting.id,
    items.map((item) => item.id),
    items.length > 0,
  );
  const convert = useConvertActions(meeting.id);
  const inFlight = useRef(false);
  const [results, setResults] = useState<Record<string, ConvertResult>>({});
  const [confirm, setConfirm] = useState<string[] | null>(null);
  if (!sh || items.length === 0) return null;

  const stateOf = (id: string): ActionState | undefined => states.find((state) => state.actionId === id);
  /** The task an item is already linked to (server links, or a result of this session until the refresh lands). */
  const linkOf = (id: string): ActionTaskLink | null => stateOf(id)?.links.data?.find((link) => !link.personal) ?? results[id]?.link ?? null;
  /** A personal-task link is a different, independent thing: shown on its own, never removed, never counted as the conversion. */
  const personalLinkOf = (id: string): ActionTaskLink | null => stateOf(id)?.links.data?.find((link) => link.personal) ?? null;
  const converted = (id: string) => linkOf(id) !== null;
  const released = (id: string) => stateOf(id)?.release.data?.active === true;
  const allowed = destination.data?.canCreateTasks === true;
  const failedIds = items.filter((item) => !converted(item.id) && (results[item.id]?.status === "failed" || results[item.id]?.status === "not-attempted")).map((item) => item.id);
  const eligible = items.filter((item) => !converted(item.id) && released(item.id)).map((item) => item.id);

  const run = (ids: string[]) => {
    // Synchronous guard: a repeated click or double submit never starts a second batch.
    if (inFlight.current || convert.isPending || ids.length === 0) return;
    inFlight.current = true;
    convert.mutate(ids, {
      onSuccess: (list) => setResults((previous) => ({ ...previous, ...Object.fromEntries(list.map((result) => [result.actionId, result])) })),
      onError: (error) => toast({ title: errorText(error), tone: "danger" }),
      onSettled: () => {
        inFlight.current = false;
      },
    });
  };
  const shown = items.filter((item) => results[item.id]);
  const counts = {
    ok: shown.filter((item) => results[item.id]!.status === "converted" || results[item.id]!.status === "already").length,
    failed: shown.filter((item) => results[item.id]!.status === "failed").length,
    skipped: shown.filter((item) => results[item.id]!.status === "not-attempted").length,
  };
  const workspace = destination.data?.name || meeting.source.name;
  const blockedKey = destination.data && destination.data.canCreateTasks !== true ? destination.data.blocked : null;

  return (
    <section aria-labelledby="sh4b-convert" className="flex flex-col gap-2">
      <h2 id="sh4b-convert" className="text-sm font-bold">
        {t("title")}
      </h2>
      <p className="text-xs text-fg-secondary">{workspace ? t("intro", { workspace }) : t("introNoName")}</p>
      {destination.isError ? <p role="alert" className="text-xs text-danger-text">{errorText(destination.error)}</p> : null}
      {blockedKey ? (
        <p role="status" className="rounded-2xl bg-warning-soft px-3 py-2 text-xs text-warning-text">
          {t(`blocked.${blockedKey}`)}
        </p>
      ) : null}
      <ul className="flex flex-col gap-2">
        {items.map((item) => (
          <ConversionRow key={item.id} meeting={meeting} item={item} state={stateOf(item.id)} link={linkOf(item.id)} personalLink={personalLinkOf(item.id)} allowed={allowed} pending={convert.isPending} onConvert={() => setConfirm([item.id])} />
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" disabled={!allowed || convert.isPending || eligible.length === 0} loading={convert.isPending} onClick={() => setConfirm(eligible)}>
          {t("convertAll", { count: eligible.length })}
        </Button>
        {failedIds.length > 0 ? (
          <Button size="sm" variant="outline" disabled={!allowed || convert.isPending} onClick={() => run(failedIds)}>
            {t("retryFailed", { count: failedIds.length })}
          </Button>
        ) : null}
      </div>
      {shown.length > 0 ? (
        <div role="status" aria-live="polite" className="flex flex-col gap-1 rounded-2xl bg-subtle p-3 text-xs">
          <h3 className="font-bold">{t("results")}</h3>
          <p>{t("resultSummary", { ok: counts.ok, failed: counts.failed, skipped: counts.skipped })}</p>
          <ul className="flex flex-col gap-1">
            {shown.map((item) => {
              const result = results[item.id]!;
              return (
                <li key={item.id} data-status={result.status} className="flex flex-wrap items-center gap-2">
                  <bdi className="font-semibold">{item.text}</bdi>
                  <span>{t(`status.${result.status}`)}</span>
                  {result.error ? <span className="text-danger-text">{t(`reason.${reasonKey(result.error)}`)}</span> : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {confirm ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setConfirm(null)}
          title={workspace ? t("confirmTitle", { workspace }) : t("confirmTitleNoName")}
          description={confirm.length === 1 ? t("confirmOne") : t("confirmMany", { count: confirm.length })}
          confirmLabel={t("confirm")}
          onConfirm={() => {
            const ids = confirm;
            setConfirm(null);
            run(ids);
          }}
        />
      ) : null}
    </section>
  );
}

function ConversionRow({
  meeting,
  item,
  state,
  link,
  personalLink,
  allowed,
  pending,
  onConvert,
}: {
  meeting: MeetingDetail;
  item: ActionItem;
  state: ActionState | undefined;
  link: ActionTaskLink | null;
  personalLink: ActionTaskLink | null;
  allowed: boolean;
  pending: boolean;
  onConvert: () => void;
}) {
  const t = useTranslations("SharedSh4b.convert");
  const release = state?.release.data;
  const href = link?.task ? taskHref(meeting, link.task.id) : null;
  return (
    <li data-testid={`convert-${item.id}`} className="flex flex-wrap items-center gap-3 rounded-2xl bg-subtle p-3 text-sm">
      <Icon icon={ListChecks} size={16} className="text-scope-deep" />
      <span dir="auto" className="min-w-40 flex-1 font-semibold">
        {item.text}
      </span>
      {state?.pending ? null : release ? (
        <span className="rounded-pill bg-surface px-3 py-1 text-xs font-bold">{release.active ? t("released") : t("notReleased")}</span>
      ) : (
        <span className="text-xs text-fg-secondary">{t("releaseUnknown")}</span>
      )}
      {release && meeting.canEdit && !link ? <ReleaseToggle meetingId={meeting.id} actionId={item.id} active={release.active} revision={release.revision} /> : null}
      {link ? (
        <>
          <span className="text-xs font-bold text-success-text">{t("converted")}</span>
          <span className="rounded-pill bg-surface px-2 py-0.5 text-xs font-semibold">{t(meeting.source.kind === "project" ? "projectTask" : "teamTask")}</span>
          {href ? (
            <Link href={href} className="rounded-pill bg-surface px-3 py-1 text-xs font-bold text-scope-deep hover:underline">
              {t("openTask")}
            </Link>
          ) : (
            <span className="text-xs text-fg-secondary">{t("taskNotReadable")}</span>
          )}
        </>
      ) : (
        <Button size="sm" variant="secondary" disabled={!allowed || pending || !release?.active} onClick={onConvert} aria-describedby={release && !release.active ? `needs-release-${item.id}` : undefined}>
          {t("convert")}
        </Button>
      )}
      {personalLink ? (
        <span className="flex basis-full flex-wrap items-center gap-2 text-xs">
          <span className="rounded-pill bg-surface px-2 py-0.5 font-semibold">{t("personalTask")}</span>
          {personalLink.task ? (
            <Link href={`/personal/tasks/${encodeURIComponent(personalLink.task.id)}`} className="font-bold text-scope-deep hover:underline">
              {t("openPersonalTask")}
            </Link>
          ) : (
            <span className="text-fg-secondary">{t("taskNotReadable")}</span>
          )}
          <span className="text-fg-secondary">{t("personalIndependent")}</span>
        </span>
      ) : null}
      {!link && release && !release.active ? (
        <span id={`needs-release-${item.id}`} className="basis-full text-xs text-fg-secondary">
          {t("needsRelease")}
        </span>
      ) : null}
    </li>
  );
}

function ReleaseToggle({ meetingId, actionId, active, revision }: { meetingId: string; actionId: string; active: boolean; revision: number }) {
  const t = useTranslations("SharedSh4b.convert");
  const errorText = useSh4bErrorText();
  const set = useSetRelease(meetingId, actionId);
  return (
    <Button
      size="sm"
      variant="outline"
      title={t("releaseHint")}
      loading={set.isPending}
      disabled={set.isPending}
      onClick={() =>
        set.mutate(
          { active: !active, revision },
          {
            onSuccess: () => toast({ title: t("releaseDone") }),
            // A 409 means someone changed the release: the mutation refreshes every read; say so instead of retrying onto newer state.
            onError: (error) => toast({ title: toSh4bError(error).kind === "conflict" ? t("releaseStale") : errorText(error), tone: "danger" }),
          },
        )
      }
    >
      {active ? t("withdrawRelease") : t("release")}
    </Button>
  );
}
