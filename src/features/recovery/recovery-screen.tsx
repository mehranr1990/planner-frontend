"use client";

import { isLocalTree } from "@/api/local-tree";
import { ArchiveRestore, Trash2 } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { EmptyState, ErrorState, LoadingState } from "@/components/feedback/state-views";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { RecoveryError, type RecoverableItem, type RecoverableKind } from "@/data/personal-services";
import { useRecoverableItems, useRecoverItem } from "@/data/personal-services-queries";
import { companyHref, projectHref, teamHref } from "@/features/navigation/contexts";
import { socialHref } from "@/features/social/paths";
import { useRecoveryFormat } from "./recovery-format";

/*
 * FND-1 · Recently deleted (/recently-deleted). The list is the server's own, durable and
 * custodian-scoped directory (GET /me/recoverable-items): nothing here is remembered by the
 * browser and nobody else's deleted content is ever listed. Deadlines are the server's, shown
 * with date and time. Recovery re-checks everything server side: password, one-use proof, live
 * revision and generation. Files are not listed: a deleted file has its own short Undo window.
 */

/** Where the restored item lives (the same routes the rest of the app uses). */
export function recoveredHref(item: Pick<RecoverableItem, "kind" | "id">): string {
  switch (item.kind) {
    case "PROJECT":
      return projectHref(item.id);
    case "TEAM":
      return teamHref(item.id);
    case "COMPANY":
      return companyHref(item.id);
    case "SOCIAL_GROUP":
      return socialHref.group(item.id);
    case "SOCIAL_ACTIVITY":
      return `/social/activities/${encodeURIComponent(item.id)}`;
    case "CONVERSATION":
      return `/messages/${encodeURIComponent(item.id)}`;
    case "MEETING":
      return `/messages/meetings/${encodeURIComponent(item.id)}`;
  }
}

export function RecentlyDeletedScreen() {
  const t = useTranslations("Recovery");
  const items = useRecoverableItems();
  const format = useRecoveryFormat();
  const [recovering, setRecovering] = useState<RecoverableItem | null>(null);
  // The server drops items after their window; an item whose deadline just passed is not offered.
  const open = (items.data ?? []).filter((item) => !format.remaining(item.recoveryDeadline).ended);

  return (
    <section aria-labelledby="recently-deleted" className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-4">
      <div className="flex flex-col gap-1">
        <h1 id="recently-deleted" className="type-title text-fg">
          {t("title")}
        </h1>
        <p className="text-sm text-fg-secondary">{t(isLocalTree() ? "introLocal" : "intro")}</p>
      </div>
      {items.isPending ? <LoadingState label={t("loading")} /> : null}
      {items.isError ? <ErrorState title={t("loadFailed")} onRetry={() => void items.refetch()} /> : null}
      {items.data && open.length === 0 ? <EmptyState variant="card" icon={Trash2} title={t("empty")} description={t("emptyBody")} titleAs="h2" /> : null}
      {open.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {open.map((item) => (
            <RecoverableRow key={`${item.kind}:${item.id}`} item={item} onRecover={() => setRecovering(item)} />
          ))}
        </ul>
      ) : null}
      {items.data?.length ? <p className="text-xs font-medium text-fg-secondary">{t("filesNote")}</p> : null}
      {recovering ? <RecoverDialog item={recovering} onClose={() => setRecovering(null)} /> : null}
    </section>
  );
}

function RecoverableRow({ item, onRecover }: { item: RecoverableItem; onRecover: () => void }) {
  const t = useTranslations("Recovery");
  const format = useRecoveryFormat();
  const left = format.remaining(item.recoveryDeadline);
  const title = item.title?.trim() || t("untitled");
  return (
    <li className="flex flex-wrap items-center gap-3 rounded-[22px] bg-surface p-3 inset-ring inset-ring-outline">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-xs font-bold tracking-[0.08em] text-fg-secondary uppercase">{t(`kind.${item.kind}`)}</span>
        <bdi className="truncate text-sm font-bold text-fg">{title}</bdi>
        <span className="text-xs font-medium text-fg-secondary">{t("until", { when: format.dateTime(item.recoveryDeadline) })}</span>
        <span className="text-xs font-semibold text-warning-text">{left.days > 0 ? t("left", { days: format.number(left.days), hours: format.number(left.hours) }) : t("leftHours", { hours: format.number(left.hours) })}</span>
      </span>
      <Button variant="secondary" className="gap-2" onClick={onRecover}>
        <Icon icon={ArchiveRestore} size={16} />
        {t("recover")}
      </Button>
    </li>
  );
}

const ERROR_KEY = { password: "errors.password", forbidden: "errors.forbidden", ended: "errors.ended", changed: "errors.changed" } as const satisfies Record<RecoveryError["code"], string>;

function RecoverDialog({ item, onClose }: { item: RecoverableItem; onClose: () => void }) {
  const t = useTranslations("Recovery");
  const recover = useRecoverItem();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  // On-device (local tree) recovery has no account password to ask for.
  const needsPassword = item.kind !== "SOCIAL_ACTIVITY" && !isLocalTree();
  const label = item.title?.trim() || t("untitled");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (recover.isPending || (needsPassword && !password)) return;
    setError(null);
    recover.mutate(
      { item, password },
      {
        onSuccess: () => {
          toast({ title: t("done", { name: label }), tone: "success", action: { label: t("open"), altText: t("openAlt", { name: label }), onClick: () => window.location.assign(recoveredHref(item)) } });
          onClose();
        },
        onError: (cause) => setError(t(cause instanceof RecoveryError ? ERROR_KEY[cause.code] : "errors.generic")),
        // The password never outlives the attempt.
        onSettled: () => setPassword(""),
      },
    );
  };

  return (
    <Dialog open onOpenChange={(next) => !next && !recover.isPending && onClose()}>
      <DialogContent title={t("dialogTitle", { name: label })} description={t(`restores.${item.kind}`)} size="sm">
        <form method="post" onSubmit={submit} className="flex flex-col gap-4">
          {needsPassword ? (
            <Field invalid={error !== null}>
              <FieldLabel>{t("password")}</FieldLabel>
              <Input type="password" autoComplete="current-password" autoFocus value={password} onChange={(event) => setPassword(event.target.value)} />
              <FieldDescription>{t("passwordHint")}</FieldDescription>
            </Field>
          ) : null}
          {error ? <InlineAlert tone="danger" title={error} /> : null}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose} disabled={recover.isPending}>
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={recover.isPending || (needsPassword && !password)}>
              {t("recover")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A link used after a delete flow: "Recoverable until {date time}" + where to recover. */
export function RecoveryNotice({ deadline }: { deadline: string | null }) {
  const t = useTranslations("Recovery");
  const format = useRecoveryFormat();
  return (
    <p className="text-sm text-fg-secondary">
      {deadline ? t("scheduled", { when: format.dateTime(deadline) }) : t("scheduledUnknown")}{" "}
      <Link href="/recently-deleted" className="font-semibold text-scope-deep underline-offset-2 hover:underline">
        {t("goRecover")}
      </Link>
    </p>
  );
}

export type { RecoverableKind };
