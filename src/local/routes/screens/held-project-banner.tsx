"use client";

// The banner of a HELD Project (it became shared; P12 D-11). Plain words, two honest actions, all offline: export my
// local work and keep as read-only copy; plus a note that "discard" is a later decision (never built here).
// Never dismissible while the hold lasts. Persian strings are AI-written (see localHeld.json) and need human review.
import { Eye } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AccessBannerAction } from "@/components/feedback/access-banner";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/cn";
import { subscribeLocalChanges } from "../../db";
import { buildHeldExportFile, downloadJson, HELD_DISCARD_AVAILABLE, keepHeldAsReadOnlyCopy, readHeldState, type HeldState } from "../../repos/projects/core/held-actions";
import { useLocalProfile } from "../../repos/provider";
import { makeRepoContext } from "../../repos/shared/context";

type Notice = { kind: "ok" | "error"; text: string } | null;

export interface HeldProjectBannerViewProps {
  state: HeldState;
  busy: boolean;
  notice: Notice;
  date: string;
  onExport: () => void;
  onKeep: () => void;
  className?: string;
}

export function HeldProjectBannerView({ state, busy, notice, date, onExport, onKeep, className }: HeldProjectBannerViewProps) {
  const t = useTranslations("LocalHeld");
  return (
    <div role="status" data-banner="held" className={cn("flex flex-col gap-2 rounded-row bg-scope-soft px-4 py-3 text-sm text-scope-deep", className)}>
      <div className="flex items-start gap-3">
        <Icon icon={Eye} size={18} className="mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{t("title")}</p>
          <p>{t("body")}</p>
          <p>{t("pending", { count: state.unsentOps })}</p>
          {state.since !== null ? <p>{t("heldSince", { date })}</p> : null}
          {state.choice ? <p>{t("kept")}</p> : null}
          {HELD_DISCARD_AVAILABLE ? null : <p data-testid="held-discard-later">{t("discardLater")}</p>}
          {notice ? <p role={notice.kind === "error" ? "alert" : undefined}>{notice.text}</p> : null}
        </div>
      </div>
      <div className="flex flex-wrap gap-2 ps-[30px]">
        <AccessBannerAction disabled={busy} onClick={onExport}>
          {busy ? t("exporting") : t("export")}
        </AccessBannerAction>
        <AccessBannerAction disabled={busy || state.choice !== null} onClick={onKeep}>
          {t("keep")}
        </AccessBannerAction>
      </div>
    </div>
  );
}

/** Connected banner: reads the hold from the profile database, exports and records the choice. No network. */
export function HeldProjectBanner({ projectId, className }: { projectId: string; className?: string }) {
  const { db } = useLocalProfile();
  const t = useTranslations("LocalHeld");
  const locale = useLocale();
  const [state, setState] = useState<HeldState>({ held: true, since: null, unsentOps: 0, choice: null });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const ctx = useMemo(() => makeRepoContext(), []);

  const reload = useCallback(async () => {
    if (db) setState(await readHeldState(db, projectId));
  }, [db, projectId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial load of the held state
    void reload();
    return db ? subscribeLocalChanges(db.name, () => void reload()) : undefined;
  }, [db, reload]);

  const onExport = async () => {
    if (!db) return;
    setBusy(true);
    setNotice(null);
    try {
      const file = await buildHeldExportFile(db, ctx, projectId);
      downloadJson(file.filename, file.json);
      setNotice({ kind: "ok", text: t("exported") });
    } catch {
      setNotice({ kind: "error", text: t("exportFailed") });
    } finally {
      setBusy(false);
    }
  };
  const onKeep = async () => {
    if (!db) return;
    setBusy(true);
    setNotice(null);
    try {
      await keepHeldAsReadOnlyCopy(db, ctx, projectId);
      await reload();
    } catch {
      setNotice({ kind: "error", text: t("keepFailed") });
    } finally {
      setBusy(false);
    }
  };
  const date = state.since === null ? "" : new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(state.since);
  return <HeldProjectBannerView state={state} busy={busy} notice={notice} date={date} onExport={() => void onExport()} onKeep={() => void onKeep()} className={className} />;
}
