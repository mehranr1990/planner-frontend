"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import type { ConversationNotifyInput, NoticeMode } from "@/data/shared/sh3";
import { useConversationNotifySettings, useGlobalNotifySettings, useSetConversationNotify } from "@/data/shared/sh3-queries";
import { messagesHref } from "../../paths";
import { sh3ErrorKey } from "./sh3-errors";

const MODES: readonly NoticeMode[] = ["all", "mentions", "muted"];

/*
 * SH-3 · my notification settings for ONE conversation (`notification-settings`): mode (all / mentions only /
 * muted), a quiet interval (both ends or none) and whether mentions stay quiet too. Replaces the single
 * mute switch in the live adapter. Shows the values the server holds: after a save the form is re-read.
 * Push: shown only as the real state from the global messaging settings; this form never claims push works.
 */
export function ConversationNotifications({ conversationId }: { conversationId: string }) {
  const t = useTranslations("SharedSh3");
  const settings = useConversationNotifySettings(conversationId);
  const global = useGlobalNotifySettings();
  const save = useSetConversationNotify(conversationId);
  const [draft, setDraft] = useState<ConversationNotifyInput | null>(null);

  if (settings.isPending)
    return (
      <p role="status" className="text-xs text-fg-secondary">
        {t("errors.loading")}
      </p>
    );
  if (settings.isError)
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="text-xs text-fg-secondary">{t("notify.loadError")}</p>
        <Button size="sm" variant="secondary" onClick={() => void settings.refetch()}>
          {t("errors.retry")}
        </Button>
      </div>
    );

  const served: ConversationNotifyInput = { mode: settings.data.mode, quietStart: settings.data.quietStart, quietEnd: settings.data.quietEnd, mentionQuiet: settings.data.mentionQuiet };
  const form = draft ?? served;
  const quiet = form.quietStart !== null || form.quietEnd !== null;
  const invalidQuiet = quiet && (!form.quietStart || !form.quietEnd || form.quietStart === form.quietEnd);
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(served);
  const patch = (next: Partial<ConversationNotifyInput>) => setDraft({ ...form, ...next });

  const push = global.data ? (!global.data.serverAvailable ? t("notify.pushUnavailable") : global.data.enabled ? t("notify.pushOn") : t("notify.pushOffAvailable")) : null;

  return (
    <form
      method="post"
      className="flex flex-col gap-3"
      aria-labelledby={`notify-${conversationId}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!dirty || invalidQuiet) return;
        save.mutate(form, {
          onSuccess: () => {
            setDraft(null);
            toast({ title: t("notify.saved") });
          },
          onError: (error) => {
            setDraft(null);
            toast({ title: t(`errors.${sh3ErrorKey(error)}`), tone: "danger" });
          },
        });
      }}
    >
      <h4 id={`notify-${conversationId}`} className="text-xs font-bold text-fg-secondary">
        {t("notify.title")}
      </h4>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span id={`notify-mode-${conversationId}`}>{t("notify.mode")}</span>
        <Select aria-labelledby={`notify-mode-${conversationId}`} value={form.mode} onValueChange={(mode) => patch({ mode: mode as NoticeMode })} className="w-48">
          {MODES.map((mode) => (
            <SelectItem key={mode} value={mode}>
              {t(`notify.modes.${mode}`)}
            </SelectItem>
          ))}
        </Select>
      </div>
      <p className="text-xs text-fg-secondary">{t("notify.modeHint")}</p>
      <Switch
        label={t("notify.quiet")}
        description={t("notify.quietHint")}
        checked={quiet}
        onCheckedChange={(on) => patch(on ? { quietStart: "22:00", quietEnd: "07:00" } : { quietStart: null, quietEnd: null })}
      />
      {quiet ? (
        <div className="flex flex-wrap gap-3">
          <label className="flex flex-col gap-1 text-xs font-semibold">
            {t("notify.quietFrom")}
            <Input type="time" dir="ltr" value={form.quietStart ?? ""} onChange={(event) => patch({ quietStart: event.target.value || null })} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold">
            {t("notify.quietTo")}
            <Input type="time" dir="ltr" value={form.quietEnd ?? ""} onChange={(event) => patch({ quietEnd: event.target.value || null })} />
          </label>
        </div>
      ) : null}
      {invalidQuiet ? (
        <p role="alert" className="text-xs font-semibold text-danger">
          {t("notify.quietInvalid")}
        </p>
      ) : null}
      <Switch label={t("notify.mentionQuiet")} checked={form.mentionQuiet} onCheckedChange={(on) => patch({ mentionQuiet: on })} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" variant="secondary" loading={save.isPending} disabled={!dirty || invalidQuiet}>
          {t("notify.save")}
        </Button>
        {dirty ? <span className="text-xs text-fg-secondary">{t("notify.dirty")}</span> : null}
      </div>
      {push ? (
        <p className="text-xs text-fg-secondary">
          {push}{" "}
          <Link href={messagesHref.settings} className="font-semibold underline">
            {t("notify.pushLink")}
          </Link>
        </p>
      ) : null}
    </form>
  );
}
