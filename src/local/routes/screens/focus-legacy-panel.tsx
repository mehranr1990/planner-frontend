"use client";

// The entry point for earlier browser-stored Focus data, shown on the Focus screen (route /personal/focus) above the
// timer. Nothing is imported, adopted or removed on its own: every action asks first and shows what will be copied.
//  - ownerless data (bare keys, or keys of an account with no profile here): Adopt into THIS profile / Discard. Once a
//    profile adopts a batch, every other profile sees it as read-only information.
//  - keys of THIS account (P13): Import into this profile, then optionally remove the old browser copy.
import { useLocale } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { InlineAlert, InlineAlertAction } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { refreshFocusStorage } from "@/features/focus/focus-store";
import { useLocalProfile } from "../../boot/adapters";
import { CONFIRM_READOPT_TEXT, adoptFocusBatch, discardFocusBatch, importScopedFocus, removeScopedFocusSource, scanFocusSources, type FocusBatch } from "../../repos/focus/legacy";
import type { LocalDb } from "../../db";

const TEXT = {
  en: {
    ownerlessTitle: "Earlier Focus data found on this device",
    counts: (cycles: number, session: boolean) => `${cycles} unsent cycle(s)${session ? " and a running session" : ""}`,
    ownerlessBody: (counts: string) => `${counts} were saved by the browser before accounts. They belong to no account until you decide. Adopting copies them into this profile only (they stay unsent) and no other profile can adopt them afterwards.`,
    adopt: "Adopt into this profile",
    adoptTitle: "Adopt this data into this profile?",
    adoptBody: (counts: string) => `${counts} will be copied into this profile and stay unsent. This choice is recorded on this device: no other profile can adopt the same data afterwards.`,
    resumeBody: (counts: string) => `An earlier adoption of ${counts} into this profile did not finish. Continue to complete the same adoption.`,
    resume: "Finish adoption",
    discard: "Discard",
    discardTitle: "Discard earlier Focus data?",
    discardBody: "These cycles and the session are removed from this device and cannot be recovered. The decision is recorded.",
    confirm: "Confirm",
    elsewhereTitle: "Earlier Focus data already adopted",
    elsewhereBody: "This data was already adopted by another profile on this device. It cannot be adopted again here.",
    unknownTitle: "Earlier Focus data was marked adopted",
    unknownBody: (counts: string) => `${counts} still in the browser were marked adopted earlier, but it is not known into which profile. To adopt them into this profile anyway, type ${CONFIRM_READOPT_TEXT}.`,
    typeLabel: "Confirmation text",
    discardedTitle: "Discarded Focus data left in the browser",
    discardedBody: "You discarded this data earlier but it was not fully removed.",
    finish: "Finish removing",
    importTitle: "Earlier Focus data of this account",
    importBody: (counts: string) => `${counts} saved in this browser for this account can be imported into this profile. They stay unsent; the browser copy is kept until the import is verified.`,
    import: "Import into this profile",
    importConfirmTitle: "Import into this profile?",
    importConfirmBody: (counts: string) => `${counts} will be copied into this profile. The old browser copy stays until you remove it.`,
    removeTitle: "Imported Focus data is still in the browser",
    removeBody: "The import was verified. You can remove the old browser copy now; nothing in this profile is affected.",
    remove: "Remove old copy",
    removeConfirmTitle: "Remove the old browser copy?",
    removeConfirmBody: "Only the old browser keys of this account are removed. The data already in this profile stays.",
    otherTitle: "Earlier Focus data of another account",
    otherBody: "This device holds earlier Focus data of another account that has its own profile. Open that account to import it.",
    taken: "This data was just adopted by another profile on this device.",
    conflict: "Finish or clear the current Focus session first.",
    failed: "Could not complete this. Nothing was lost; try again.",
    unreadable: "The saved text cannot be read; it is kept untouched.",
  },
  fa: {
    ownerlessTitle: "داده‌های فوکوس قدیمی در این دستگاه",
    counts: (cycles: number, session: boolean) => `${cycles} چرخه ثبت‌نشده${session ? " و یک جلسه در حال اجرا" : ""}`,
    ownerlessBody: (counts: string) => `${counts} پیش از حساب‌ها در مرورگر ذخیره شده‌اند و تا تصمیم شما به هیچ حسابی تعلق ندارند. افزودن آن‌ها را فقط به این پروفایل کپی می‌کند (ارسال‌نشده می‌مانند) و پس از آن هیچ پروفایل دیگری نمی‌تواند آن‌ها را بردارد.`,
    adopt: "افزودن به این پروفایل",
    adoptTitle: "این داده‌ها به این پروفایل اضافه شوند؟",
    adoptBody: (counts: string) => `${counts} به این پروفایل کپی می‌شوند و ارسال‌نشده می‌مانند. این انتخاب در همین دستگاه ثبت می‌شود و هیچ پروفایل دیگری نمی‌تواند همان داده‌ها را بردارد.`,
    resumeBody: (counts: string) => `افزودن قبلی ${counts} به این پروفایل کامل نشد. برای تکمیل همان عملیات ادامه دهید.`,
    resume: "تکمیل افزودن",
    discard: "حذف",
    discardTitle: "داده‌های فوکوس قدیمی حذف شوند؟",
    discardBody: "این چرخه‌ها و جلسه از این دستگاه حذف می‌شوند و قابل بازیابی نیستند. این تصمیم ثبت می‌شود.",
    confirm: "تأیید",
    elsewhereTitle: "داده‌های فوکوس قدیمی قبلاً برداشته شده‌اند",
    elsewhereBody: "این داده‌ها پیش‌تر به پروفایل دیگری در همین دستگاه اضافه شده‌اند و دوباره در اینجا قابل افزودن نیستند.",
    unknownTitle: "داده‌های فوکوس قدیمی «افزوده‌شده» علامت خورده‌اند",
    unknownBody: (counts: string) => `${counts} هنوز در مرورگر هستند و پیش‌تر افزوده‌شده علامت خورده‌اند، اما معلوم نیست به کدام پروفایل. برای افزودن به این پروفایل، ${CONFIRM_READOPT_TEXT} را تایپ کنید.`,
    typeLabel: "متن تأیید",
    discardedTitle: "داده‌های حذف‌شدهٔ فوکوس هنوز در مرورگر مانده‌اند",
    discardedBody: "پیش‌تر این داده‌ها را حذف کردید اما کامل پاک نشده‌اند.",
    finish: "تکمیل حذف",
    importTitle: "داده‌های فوکوس قدیمی این حساب",
    importBody: (counts: string) => `${counts} که در این مرورگر برای این حساب ذخیره شده‌اند را می‌توان به این پروفایل وارد کرد. ارسال‌نشده می‌مانند و نسخهٔ مرورگر تا تأیید ورود نگه داشته می‌شود.`,
    import: "ورود به این پروفایل",
    importConfirmTitle: "به این پروفایل وارد شود؟",
    importConfirmBody: (counts: string) => `${counts} به این پروفایل کپی می‌شوند. نسخهٔ قدیمی مرورگر تا زمانی که حذفش نکنید می‌ماند.`,
    removeTitle: "داده‌های واردشدهٔ فوکوس هنوز در مرورگر هستند",
    removeBody: "ورود تأیید شد. اکنون می‌توانید نسخهٔ قدیمی مرورگر را حذف کنید؛ چیزی در این پروفایل تغییر نمی‌کند.",
    remove: "حذف نسخهٔ قدیمی",
    removeConfirmTitle: "نسخهٔ قدیمی مرورگر حذف شود؟",
    removeConfirmBody: "فقط کلیدهای قدیمی مرورگر این حساب حذف می‌شوند. داده‌های موجود در این پروفایل می‌مانند.",
    otherTitle: "داده‌های فوکوس قدیمی حساب دیگر",
    otherBody: "این دستگاه داده‌های فوکوس قدیمی حساب دیگری را دارد که پروفایل خودش را دارد. برای ورود آن‌ها وارد همان حساب شوید.",
    taken: "این داده‌ها همین الان به پروفایل دیگری در این دستگاه اضافه شدند.",
    conflict: "ابتدا جلسه فعلی فوکوس را تمام یا پاک کنید.",
    failed: "انجام نشد. چیزی از دست نرفته؛ دوباره تلاش کنید.",
    unreadable: "متن ذخیره‌شده خوانده نمی‌شود و دست‌نخورده می‌ماند.",
  },
} as const;

type Text = (typeof TEXT)[keyof typeof TEXT];

function BatchAlert({ batch, db, profile, text, className, onChanged }: { batch: FocusBatch; db: LocalDb | null; profile: string; text: Text; className?: string; onChanged: () => void }) {
  const [message, setMessage] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const counts = text.counts(batch.pending.length, batch.session !== null);
  const scoped = batch.kind === "scoped";

  const run = async (work: () => Promise<string | null>) => {
    setBusy(true);
    setMessage(null);
    try {
      setMessage(await work());
      await refreshFocusStorage();
    } catch (error) {
      setMessage((error as { code?: string })?.code === "conflict" ? text.conflict : (error as { code?: string })?.code === "invalid" ? text.unreadable : text.failed);
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  const adopt = (confirmText?: string) =>
    run(async () => {
      if (!db) return text.failed;
      const result = await adoptFocusBatch(db, profile, { ...(batch.userId ? { userId: batch.userId } : {}), ...(confirmText ? { confirmText } : {}) });
      return result.status === "taken" ? text.taken : null;
    });
  const discard = () =>
    run(async () => {
      await discardFocusBatch({ confirmed: true, ...(batch.userId ? { userId: batch.userId } : {}) });
      return null;
    });
  const importScoped = () =>
    run(async () => {
      if (!db || !batch.userId) return text.failed;
      const result = await importScopedFocus(db, batch.userId);
      return result.status === "taken" ? text.taken : result.status === "unreadable" ? text.unreadable : null;
    });
  const removeOld = () =>
    run(async () => {
      if (!db || !batch.userId) return text.failed;
      await removeScopedFocusSource(db, batch.userId);
      return null;
    });

  const confirmDialog = (label: string, title: string, description: string, onConfirm: () => Promise<void>, destructive = false, disabled = false) => (
    <ConfirmDialog tone={destructive ? "destructive" : "default"} title={title} description={description} confirmLabel={text.confirm} onConfirm={() => void onConfirm()} trigger={<InlineAlertAction disabled={busy || disabled}>{label}</InlineAlertAction>} />
  );
  const note = message ? ` ${message}` : "";

  if (batch.state === "adopted-elsewhere") return <InlineAlert tone="info" className={className} title={text.elsewhereTitle} description={text.elsewhereBody + note} />;
  if (batch.state === "discarded") {
    if (!batch.leftover) return null;
    return <InlineAlert tone="warning" className={className} title={text.discardedTitle} description={text.discardedBody + note} action={<InlineAlertAction disabled={busy} onClick={() => void discard()}>{text.finish}</InlineAlertAction>} />;
  }
  if (scoped && batch.target === "other-profile") return <InlineAlert tone="info" className={className} title={text.otherTitle} description={text.otherBody} />;
  if (scoped && batch.target === "this-profile") {
    if (batch.state === "adopted-here") {
      return <InlineAlert tone="info" className={className} title={text.removeTitle} description={text.removeBody + note} action={confirmDialog(text.remove, text.removeConfirmTitle, text.removeConfirmBody, removeOld, true)} />;
    }
    return <InlineAlert tone="warning" className={className} title={text.importTitle} description={text.importBody(counts) + note} action={confirmDialog(text.import, text.importConfirmTitle, text.importConfirmBody(counts), importScoped, false, batch.unreadable)} />;
  }
  if (batch.state === "adopted-unknown") {
    return (
      <InlineAlert
        tone="warning"
        className={className}
        title={text.unknownTitle}
        description={text.unknownBody(counts) + note}
        action={
          <>
            <input aria-label={text.typeLabel} value={typed} onChange={(event) => setTyped(event.target.value)} className="h-8 w-24 rounded border border-border bg-background px-2 text-sm" dir="ltr" />
            <InlineAlertAction disabled={busy || batch.unreadable || typed !== CONFIRM_READOPT_TEXT} onClick={() => void adopt(typed)}>
              {text.adopt}
            </InlineAlertAction>
            {confirmDialog(text.discard, text.discardTitle, text.discardBody, discard, true)}
          </>
        }
      />
    );
  }
  if (batch.state === "adopted-here") return null;
  const resume = batch.state === "resume";
  return (
    <InlineAlert
      tone="warning"
      className={className}
      title={text.ownerlessTitle}
      description={(resume ? text.resumeBody(counts) : text.ownerlessBody(counts)) + note}
      action={
        <>
          {confirmDialog(resume ? text.resume : text.adopt, text.adoptTitle, text.adoptBody(counts), () => adopt(), false, batch.unreadable)}
          {!resume && confirmDialog(text.discard, text.discardTitle, text.discardBody, discard, true)}
        </>
      }
    />
  );
}

export function FocusLegacyPanel({ className }: { className?: string }) {
  const { db, profile } = useLocalProfile();
  const text = TEXT[useLocale() === "fa" ? "fa" : "en"];
  const [batches, setBatches] = useState<FocusBatch[]>([]);

  const rescan = useCallback(() => {
    void scanFocusSources(profile, db).then(setBatches, () => setBatches([]));
  }, [profile, db]);
  useEffect(() => {
    // A deferred read: localStorage does not exist during prerender.
    const id = window.setTimeout(rescan, 0);
    return () => window.clearTimeout(id);
  }, [rescan]);

  if (!batches.length) return null;
  return (
    <div className={className}>
      <div className="flex flex-col gap-2">
        {batches.map((batch) => (
          <BatchAlert key={batch.id} batch={batch} db={db} profile={profile} text={text} onChanged={rescan} />
        ))}
      </div>
    </div>
  );
}
