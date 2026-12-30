"use client";

/*
 * Settings > Sync between devices. Off by default. The only request while Sync is off is the preview the person
 * asks for; turning on needs that preview and an explicit agreement.
 */
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState, type ReactNode } from "react";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useLocalAccount } from "../account/provider";
import { startLocalSignIn } from "../account/sign-in";
import { cardClass, downloadBlob, mutedClass } from "../device/ui";
import { BILL_MARK, recordMarkedExpense } from "../sync/bill-marks";
import type { SyncPreview } from "../sync/engine";
import { neverRecoverable, type RecoverRefusal } from "../sync/recover";
import { SyncHttpError, SyncNetworkError } from "../sync/transport";
import type { RecoveryRow } from "../sync/types";
import { rememberMode, useRunnerState, type SyncContextValue } from "./context";
import type { RunnerState } from "./runner";
import { useSyncData, type ItemName, type SyncData } from "./use-sync-data";
import { headlineOf, headlineTone, isOn, notSyncedParts, reasonKey, unreadScopes, type Headline } from "./view";

export interface SyncOverview {
  run: RunnerState;
  data: SyncData;
  headline: Headline;
  on: boolean;
}

export function useSyncOverview(sync: SyncContextValue | null): SyncOverview {
  const run = useRunnerState(sync);
  const data = useSyncData(sync, run.revision);
  return { run, data, headline: headlineOf(run, data.status, data.recovery), on: isOn(data.status) };
}

export function errorKey(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (message === "SYNC_ACCOUNT_NOT_SIGNED_IN") return "notSignedIn";
  if (message === "SYNC_ACCOUNT_MISMATCH") return "mismatch";
  if (message.startsWith("SYNC_PREVIEW_CHANGED")) return "changed";
  if (error instanceof SyncNetworkError || message === "session unknown") return "offline";
  if (error instanceof SyncHttpError) {
    if (error.status === 429) return "rate";
    if (error.status === 426) return "upgrade";
    if (error.status === 401) return "notSignedIn";
    if (error.status === 403) return "forbidden";
  }
  return "unknown";
}

type T = ReturnType<typeof useTranslations<"LocalSync">>;
type Key = Parameters<T>[0];
/** A dynamic key with a fallback: nothing unknown (a new type, a server code) is ever shown raw. */
const pick = (t: T, group: string, key: string, fallback: string): string => {
  const full = `${group}.${key}` as Key;
  return t(t.has(full) ? full : (`${group}.${fallback}` as Key));
};

const dot = { ok: "bg-primary", wait: "bg-outline", bad: "bg-destructive" } as const;

function Group({ title, children, testId }: { title: string; children: ReactNode; testId: string }) {
  return (
    <div className="flex flex-col gap-2" data-sync-list={testId}>
      <h3 className="font-semibold">{title}</h3>
      <ul className="flex flex-col gap-2">{children}</ul>
    </div>
  );
}

const row = "flex flex-col gap-2 rounded-md border border-outline p-3";

function Counts({ title, counts, testId }: { title: string; counts: Record<string, number>; testId: string }) {
  const t = useTranslations("LocalSync");
  const format = useFormatter();
  const entries = Object.entries(counts).filter(([, count]) => count > 0);
  if (!entries.length) return null;
  return (
    <div data-sync-preview={testId}>
      <h4 className="font-semibold">{title}</h4>
      <ul className="list-inside list-disc">
        {entries.map(([type, count]) => (
          <li key={type}>{t("countRow", { label: pick(t, "types", type, "other"), count: format.number(count) })}</li>
        ))}
      </ul>
    </div>
  );
}

function TurnOn({ sync, account }: { sync: SyncContextValue; account: string }) {
  const t = useTranslations("LocalSync");
  const local = useLocalAccount();
  const [preview, setPreview] = useState<SyncPreview | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState<"review" | "enable" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const review = async (keep?: string) => {
    setBusy("review");
    setError(keep ?? null);
    setAgreed(false);
    try {
      setPreview(await sync.engine.preview(local.userId!));
    } catch (failure) {
      setPreview(null);
      setError(errorKey(failure));
    } finally {
      setBusy(null);
    }
  };

  const enable = async () => {
    if (!preview) return;
    setBusy("enable");
    setError(null);
    try {
      await sync.engine.enable({ accountId: preview.accountId, confirm: preview.action });
      await rememberMode(sync.profileId, true).catch(() => undefined);
      setPreview(null);
      // Not awaited: the first cycle may take long and has its own status line.
      void sync.runner.syncNow();
    } catch (failure) {
      const key = errorKey(failure);
      if (key === "changed") await review("changed");
      else setError(key);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {error ? (
        <p role="alert" className="text-danger-text">
          {pick(t, "error", error, "unknown")}
        </p>
      ) : null}
      {preview && preview.accountId === local.userId ? (
        <div className="flex flex-col gap-3" data-sync="preview">
          <h3 className="font-semibold">{t("previewTitle")}</h3>
          <p data-sync-action={preview.action}>{t(`action.${preview.action}`)}</p>
          <Counts testId="upload" title={t("list.upload")} counts={preview.localOnly} />
          <Counts testId="download" title={t("list.download")} counts={preview.cloudOnly} />
          <Counts testId="matched" title={t("list.matched")} counts={preview.matched} />
          <Counts testId="differing" title={t("list.differing")} counts={preview.differing} />
          <Counts testId="local" title={t("list.local")} counts={preview.onlyOnThisDevice} />
          <Counts testId="unsupported" title={t("list.unsupported")} counts={preview.unsupportedCloud} />
          <div className="flex flex-col gap-1 rounded-md border border-outline p-3" data-sync="consent">
            <h4 className="font-semibold">{t("consent.title")}</h4>
            <p>{t("consent.stored")}</p>
            <p>{t("consent.local")}</p>
            <p>{t("consent.saturday")}</p>
            <p>{t("consent.off")}</p>
          </div>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1 size-4 accent-primary" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} />
            <span>{t("consent.agree")}</span>
          </label>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={!agreed || busy !== null} onClick={() => void enable()}>
              {busy === "enable" ? t("turningOn") : t("turnOn")}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setPreview(null)}>
              {t("cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-1">
          <p>{t("linkedTo", { account })}</p>
          <p className={mutedClass}>{t("reviewHint")}</p>
          <div>
            <Button size="sm" disabled={busy !== null} onClick={() => void review()}>
              {busy === "review" ? t("reviewing") : t("review")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function OffBody({ sync }: { sync: SyncContextValue }) {
  const t = useTranslations("LocalSync");
  const account = useLocalAccount();
  if (account.session === "checking") return <p role="status">{t("checkingSignIn")}</p>;
  if (account.session !== "signed-in" || !account.userId) {
    return (
      <div className="flex flex-col gap-2">
        <p>{t(account.session === "signed-out" ? "signedOut" : "unknownSession")}</p>
        <div>
          <Button size="sm" variant="outline" onClick={() => void startLocalSignIn()}>
            {t("signIn")}
          </Button>
        </div>
      </div>
    );
  }
  // An account's own data only ever syncs with that account.
  if (account.mismatch && account.openAccountRef !== undefined) {
    return (
      <div className="flex flex-col gap-2">
        <p>{t("otherAccount")}</p>
        <div>
          <Button size="sm" onClick={() => void account.switchToAccount()}>
            {t("openAccountData")}
          </Button>
        </div>
      </div>
    );
  }
  const label = account.label ?? t("thisAccount");
  return (
    <>
      {account.openAccountRef === undefined ? <p>{t("deviceData", { account: label })}</p> : null}
      <TurnOn key={account.userId} sync={sync} account={label} />
    </>
  );
}

function shown(value: unknown, t: T): string {
  if (value === null || value === undefined || value === "") return t("empty");
  if (typeof value === "boolean") return t(value ? "yes" : "no");
  if (typeof value === "string" || typeof value === "number") return String(value);
  return JSON.stringify(value);
}

function Sides({ entry }: { entry: RecoveryRow }) {
  const t = useTranslations("LocalSync");
  const mine = entry.local as Record<string, unknown> | null;
  const theirs = entry.remote as Record<string, unknown> | null;
  const keys = [...new Set([...Object.keys(mine ?? {}), ...Object.keys(theirs ?? {})])].filter((key) => JSON.stringify(mine?.[key]) !== JSON.stringify(theirs?.[key]));
  return (
    <div className="grid grid-cols-2 gap-2">
      {[
        ["mine", mine],
        ["theirs", theirs],
      ].map(([side, fields]) => (
        <div key={side as string} className="min-w-0 rounded-md bg-subtle p-2" data-sync-side={side as string}>
          <p className="font-semibold">{t(side as "mine" | "theirs")}</p>
          {fields === null ? (
            <p>{t("deleted")}</p>
          ) : (
            keys.map((key) => (
              <p key={key} className="break-words">
                <span className={mutedClass}>{pick(t, "fields", key, "other")}: </span>
                <bdi>{shown((fields as Record<string, unknown>)[key], t)}</bdi>
              </p>
            ))
          )}
        </div>
      ))}
    </div>
  );
}

/* "Recover as new" of a deletion copy, or why this copy cannot become a new item. */
function Recover({ sync, entry, disabled }: { sync: SyncContextValue; entry: RecoveryRow; disabled: boolean }) {
  const t = useTranslations("LocalSync");
  const format = useFormatter();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<RecoverRefusal | null>(null);
  if (entry.recoveredAs) {
    const lost = entry.recoveredAs.dropped;
    return (
      <p role="status" data-sync-recovered={entry.recoveredAs.localId}>
        {t("recover.done")}
        {lost.length ? ` ${t("recover.lost", { parts: format.list(lost.map((part) => pick(t, "recover.dropped", part, "link"))) })}` : null}
      </p>
    );
  }
  const never = neverRecoverable(entry);
  if (never) return <p className={mutedClass} data-sync-unrecoverable={never}>{pick(t, "recover.reasons", never, "server")}</p>;
  const recover = async () => {
    setBusy(true);
    setRefused(null);
    try {
      const result = await sync.engine.recoverAsNew(entry.id);
      if (result.ok) void sync.runner.syncNow();
      else setRefused(result.reason);
    } catch (failure) {
      console.error("Recover as new failed", failure);
      setRefused("failed");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {refused ? (
        <p role="alert" className="text-danger-text">
          {pick(t, "recover.reasons", refused, "failed")}
        </p>
      ) : null}
      <div>
        <Button size="sm" disabled={disabled || busy} onClick={() => void recover()}>
          {t("recover.button")}
        </Button>
      </div>
    </>
  );
}

type Pending = { projectId: string; name: string; action: "delete" | "restore" };

/* Deleting or restoring a Project in the cloud needs the password: asked here, sent once, kept nowhere. */
function CloudProjects({ sync, revision }: { sync: SyncContextValue; revision: number }) {
  const t = useTranslations("LocalSync");
  const [items, setItems] = useState<Pending[]>([]);
  const [password, setPassword] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    void sync.projects?.pending().then((next) => live && setItems(next));
    return () => {
      live = false;
    };
  }, [sync, revision, round]);
  if (!items.length) return null;
  const send = async (item: Pending) => {
    const secret = password[item.projectId] ?? "";
    setBusy(true);
    setFailed(null);
    setPassword({});
    try {
      await (item.action === "delete" ? sync.projects!.remove(item.projectId, secret) : sync.projects!.restore(item.projectId, secret));
      void sync.runner.syncNow();
    } catch {
      setFailed(item.projectId);
    } finally {
      setBusy(false);
      setRound((n) => n + 1);
    }
  };
  return (
    <Group testId="projects" title={t("cloudProjects.title")}>
      {items.map((item) => (
        <li key={item.projectId} className={row}>
          <span className="font-semibold" dir="auto">
            {item.name}
          </span>
          <span className={mutedClass}>{t(`cloudProjects.${item.action}Hint`)}</span>
          {failed === item.projectId ? (
            <p role="alert" className="text-danger-text">
              {t("cloudProjects.failed")}
            </p>
          ) : null}
          <form
            className="flex flex-wrap gap-2"
            method="post"
            onSubmit={(event) => {
              event.preventDefault();
              void send(item);
            }}
          >
            <input
              type="password"
              autoComplete="current-password"
              className="min-w-0 rounded-md border border-outline bg-transparent px-3 py-1"
              aria-label={t("cloudProjects.password")}
              placeholder={t("cloudProjects.password")}
              value={password[item.projectId] ?? ""}
              onChange={(event) => setPassword({ ...password, [item.projectId]: event.target.value })}
            />
            <Button size="sm" type="submit" variant="outline" disabled={busy || !password[item.projectId]}>
              {t(`cloudProjects.${item.action}`)}
            </Button>
          </form>
        </li>
      ))}
    </Group>
  );
}

function OnBody({ sync, overview }: { sync: SyncContextValue; overview: SyncOverview }) {
  const t = useTranslations("LocalSync");
  const format = useFormatter();
  const { run, data, headline } = overview;
  const status = data.status!;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const time = (at: number) => format.dateTime(new Date(at), { dateStyle: "medium", timeStyle: "short" });

  const title = (key: string, names: Record<string, ItemName>) => {
    const type = names[key]?.type ?? key.slice(0, key.indexOf("|"));
    return (
      <span className="font-semibold" dir="auto">
        {t("itemTitle", { type: pick(t, "types", type, "other"), name: names[key]?.name ?? t("unnamed") })}
      </span>
    );
  };
  // What stays on this device is named part by part.
  const reasonText = (value: string | undefined) => {
    const parts = notSyncedParts(value);
    return parts.length ? t("notSynced", { parts: format.list(parts.map((part) => pick(t, "notSyncedParts", part, part))) }) : pick(t, "reasons", reasonKey(value), "unknown");
  };
  const reason = (value: string | undefined) => <span className={mutedClass}>{reasonText(value)}</span>;

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (failure) {
      setError(errorKey(failure));
    } finally {
      setBusy(false);
    }
  };
  const resolve = (entry: RecoveryRow, choice: "mine" | "theirs") =>
    act(async () => {
      await sync.engine.resolve(entry.id, choice);
      void sync.runner.syncNow();
    });
  const button = (label: string, onClick: () => void, variant: "primary" | "outline" | "ghost" = "outline") => (
    <Button size="sm" variant={variant} disabled={busy} onClick={onClick}>
      {label}
    </Button>
  );

  const billChoice = (key: string) => {
    const mark = data.names[key]?.mark;
    return (
      <>
        {mark ? <span>{t("billMark.detail", { amount: format.number(Number(mark.amount)), currency: mark.currency, day: format.dateTime(new Date(`${mark.paidDay}T12:00:00`), { dateStyle: "medium" }) })}</span> : null}
        <div className="flex flex-wrap gap-2">
          {mark ? (
            <ConfirmDialog
              title={t("billMark.title")}
              description={t("billMark.body", { amount: format.number(Number(mark.amount)), currency: mark.currency })}
              confirmLabel={t("billMark.record")}
              onConfirm={() =>
                act(async () => {
                  await recordMarkedExpense(sync.db, mark.id);
                  void sync.runner.syncNow();
                })
              }
              trigger={
                <Button size="sm" variant="outline" disabled={busy}>
                  {t("billMark.record")}
                </Button>
              }
            />
          ) : null}
          {button(t("keepLocal"), () => void act(() => sync.engine.leaveHere(key)))}
        </div>
      </>
    );
  };

  const conflicts = data.recovery.filter((e) => e.kind === "conflict");
  const refused = data.recovery.filter((e) => e.kind === "refused");
  const copies = data.recovery.filter((e) => e.kind !== "conflict" && e.kind !== "refused");
  const otherRefused = status.refused.filter((r) => !refused.some((e) => e.recordKey === r.record));
  // The server asked to wait; the runner clears it when the time is over.
  const waiting = run.serverUntil !== null;

  return (
    <div className="flex flex-col gap-3">
      <div role="status" className="flex items-start gap-2" data-sync-status={headline}>
        <span aria-hidden className={`mt-1.5 size-2.5 shrink-0 rounded-full ${dot[headlineTone(headline)]}`} />
        <div>
          <p className="font-semibold">{t(`status.${headline}`)}</p>
          {headline === "synced" && run.lastSyncedAt !== null ? <p className={mutedClass}>{t("lastSynced", { time: time(run.lastSyncedAt) })}</p> : null}
          {run.retryAt !== null ? <p className={mutedClass}>{t("retryAt", { time: time(run.retryAt) })}</p> : null}
        </div>
      </div>
      <p className={mutedClass}>{t("alwaysLocal")}</p>
      {error ? (
        <p role="alert" className="text-danger-text">
          {pick(t, "error", error, "unknown")}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={run.running || waiting || headline === "pausedUpgrade"} onClick={() => void sync.runner.syncNow()}>
          {t("syncNow")}
        </Button>
        <ConfirmDialog
          title={t("turnOffTitle")}
          description={t("turnOffBody")}
          confirmLabel={t("turnOff")}
          onConfirm={() =>
            act(async () => {
              await sync.engine.disable();
              await rememberMode(sync.profileId, false).catch(() => undefined);
              await sync.runner.refresh();
            })
          }
          trigger={
            <Button size="sm" variant="ghost">
              {t("turnOff")}
            </Button>
          }
        />
      </div>

      <CloudProjects sync={sync} revision={run.revision} />

      {run.report?.scopeErrors?.length ? <p data-sync-list="scopes">{t("section.scopes")}</p> : null}
      {status.conflicts > conflicts.length ? <p>{t("moreConflicts", { count: format.number(status.conflicts) })}</p> : null}
      {conflicts.length ? (
        <Group testId="conflicts" title={t("section.conflicts")}>
          {conflicts.map((entry) => (
            <li key={entry.id} className={row}>
              {title(entry.recordKey, data.names)}
              <Sides entry={entry} />
              <div className="flex flex-wrap gap-2">
                {button(t("keepMine"), () => void resolve(entry, "mine"), "primary")}
                {button(t("takeCloud"), () => void resolve(entry, "theirs"))}
              </div>
            </li>
          ))}
        </Group>
      ) : null}
      {refused.length || otherRefused.length ? (
        <Group testId="refused" title={t("section.refused")}>
          {refused.map((entry) => (
            <li key={entry.id} className={row}>
              {title(entry.recordKey, data.names)}
              {reason(entry.code)}
              <div className="flex flex-wrap gap-2">
                {button(t("retry"), () => void resolve(entry, "mine"), "primary")}
                {entry.base === null || entry.base === undefined ? (
                  button(t("keepLocal"), () => void resolve(entry, "theirs"))
                ) : (
                  // The cloud has a version: the other choice replaces the edit made here, so it is confirmed.
                  <ConfirmDialog
                    tone="destructive"
                    title={t("discardTitle")}
                    description={t("discardBody")}
                    confirmLabel={t("discardMine")}
                    onConfirm={() => resolve(entry, "theirs")}
                    trigger={
                      <Button size="sm" variant="ghost" disabled={busy}>
                        {t("discardMine")}
                      </Button>
                    }
                  />
                )}
              </div>
            </li>
          ))}
          {otherRefused.map((item) => (
            <li key={item.record} className={row}>
              {title(item.record, data.names)}
              {reason(item.code)}
            </li>
          ))}
        </Group>
      ) : null}
      {status.held.length ? (
        <Group testId="held" title={t("section.held")}>
          {status.held.map((item) => (
            <li key={item.record} className={row}>
              {title(item.record, data.names)}
              {reason(item.code)}
            </li>
          ))}
        </Group>
      ) : null}
      {status.waiting.length ? (
        <Group testId="waiting" title={t("section.waiting")}>
          {status.waiting.map((item) => (
            <li key={item.record} className={row}>
              {title(item.record, data.names)}
              {reason(item.reason)}
              {item.reason === BILL_MARK ? billChoice(item.record) : null}
            </li>
          ))}
        </Group>
      ) : null}
      {status.acknowledged?.length ? (
        <Group testId="acknowledged" title={t("section.acknowledged")}>
          {status.acknowledged.map((item) => (
            <li key={item.record} className={row}>
              {title(item.record, data.names)}
              {reason(item.reason)}
              <div>{button(t("askAgain"), () => void act(() => sync.engine.leaveHere(item.record, false)))}</div>
            </li>
          ))}
        </Group>
      ) : null}
      {status.unapplied?.length ? (
        <Group testId="unapplied" title={t("section.unapplied")}>
          {status.unapplied.map((key) => (
            <li key={key} className={row}>
              {title(key, data.names)}
            </li>
          ))}
        </Group>
      ) : null}
      {status.differs?.length ? (
        <Group testId="differs" title={t("section.differs")}>
          {status.differs.map((key) => (
            <li key={key} className={row}>
              {title(key, data.names)}
            </li>
          ))}
        </Group>
      ) : null}
      {status.unsupported?.length ? (
        <Group testId="unsupported" title={t("section.unsupported")}>
          {status.unsupported.map((item) => (
            <li key={item.type} className={row}>
              {t("countRow", { label: pick(t, "types", item.type, "other"), count: format.number(item.count) })}
            </li>
          ))}
        </Group>
      ) : null}
      {status.unsent?.length ? (
        <p data-sync-list="unsent">{t("unsent", { count: format.number(status.unsent.reduce((all, item) => all + item.count, 0)) })}</p>
      ) : null}
      {unreadScopes(status) ? <p data-sync-list="unread-scopes">{t("section.scopes")}</p> : null}
      {status.stays?.length ? (
        <Group testId="stays" title={t("section.stays")}>
          {status.stays.map((item) => (
            <li key={item.gap} className={row}>
              {t("countRow", { label: pick(t, "gaps", item.gap, "other"), count: format.number(item.count) })}
            </li>
          ))}
        </Group>
      ) : null}
      {status.keptLocal.length ? (
        <Group testId="kept" title={t("section.keptLocal")}>
          {status.keptLocal.map((key) => (
            <li key={key} className={row}>
              {title(key, data.names)}
              <div>
                {button(t("shareAgain"), () =>
                  void act(async () => {
                    await sync.engine.shareAgain(key);
                    void sync.runner.syncNow();
                  }),
                )}
              </div>
            </li>
          ))}
        </Group>
      ) : null}
      {data.cloudOnly.length ? (
        <Group testId="cloud-only" title={t("section.cloudOnly")}>
          {data.cloudOnly.map((item) => (
            <li key={item.key} className={row}>
              <span className="font-semibold" dir="auto">
                {t("itemTitle", { type: t(`cloudKind.${item.kind}`), name: item.about || t("unnamed") })}
              </span>
              <p className="whitespace-pre-wrap break-words" dir="auto">
                {item.text}
              </p>
            </li>
          ))}
        </Group>
      ) : null}
      {copies.length ? (
        <Group testId="recovery" title={t("section.recovery")}>
          {copies.map((entry) => (
            <li key={entry.id} className={row}>
              {title(entry.recordKey, data.names)}
              <span className={mutedClass}>{t(`kind.${entry.kind as "deleted-elsewhere" | "delete-kept-remote" | "access-revoked"}`)}</span>
              <Recover sync={sync} entry={entry} disabled={busy} />
              <div className="flex flex-wrap gap-2">
                {button(t("download"), () => downloadBlob(new Blob([JSON.stringify(entry, null, 2)], { type: "application/json" }), `sync-copy-${entry.localId}.json`))}
                <ConfirmDialog
                  tone="destructive"
                  title={t("removeCopyTitle")}
                  description={t("removeCopyBody")}
                  confirmLabel={t("removeCopy")}
                  onConfirm={() => resolve(entry, "theirs")}
                  trigger={
                    <Button size="sm" variant="ghost" disabled={busy}>
                      {t("removeCopy")}
                    </Button>
                  }
                />
              </div>
            </li>
          ))}
        </Group>
      ) : null}
    </div>
  );
}

export function SyncSettingsSection({ sync, overview }: { sync: SyncContextValue; overview: SyncOverview }) {
  const t = useTranslations("LocalSync");
  return (
    <section aria-labelledby="local-sync-title" className={cardClass} data-sync="section">
      <h2 id="local-sync-title" className="font-semibold">
        {t("title")}
      </h2>
      {!overview.data.status ? null : overview.on ? (
        <OnBody sync={sync} overview={overview} />
      ) : (
        <>
          <p>{t("intro")}</p>
          <OffBody sync={sync} />
        </>
      )}
    </section>
  );
}
