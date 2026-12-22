"use client";

import { useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { RepositoryError } from "@/data/repositories";
import type { TeamTimeOffRequest } from "@/data/team-domain";
import { useTeamMeetingTools } from "@/data/team-work-queries";
import { DayField } from "@/features/projects/milestones/structure-dialogs";

/*
 * P05 · TM-2 · the requester edits their own pending time-off request (dates and reason). The server allows this
 * only while the request is pending and refuses an overlap with another request; its reason is shown here and
 * nothing is reported as saved before the server answers. An approved request cannot be edited (cancel it and ask again).
 */

export function TimeOffEditButton({ teamId, request, disabled }: { teamId: string; request: TeamTimeOffRequest; disabled: boolean }) {
  const t = useTranslations("TeamCal.timeOffRequests.edit");
  const tCommon = useTranslations("Common");
  const tools = useTeamMeetingTools(teamId);
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState<string | null>(request.startDate);
  const [end, setEnd] = useState<string | null>(request.endDate);
  const [reason, setReason] = useState(request.reason ?? "");
  const [error, setError] = useState<string | null>(null);
  const wrong = Boolean(start && end && end < start);
  const unchanged = start === request.startDate && end === request.endDate && reason.trim() === (request.reason ?? "");
  const failure = (cause: unknown) =>
    cause instanceof RepositoryError && cause.code === "conflict" ? t("conflict") : cause instanceof RepositoryError && cause.code === "forbidden" ? t("forbidden") : cause instanceof RepositoryError && cause.code === "invalid" ? t("invalid") : t("failed");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!start || !end || wrong || unchanged || tools.editTimeOff.isPending) return;
    setError(null);
    tools.editTimeOff.mutate(
      { id: request.id, edit: { startDate: start, endDate: end, reason: reason.trim() || null } },
      {
        onSuccess: () => {
          toast({ title: t("saved") });
          setOpen(false);
        },
        onError: (cause) => setError(failure(cause)),
      },
    );
  };
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        disabled={disabled}
        onClick={() => {
          setStart(request.startDate);
          setEnd(request.endDate);
          setReason(request.reason ?? "");
          setError(null);
          setOpen(true);
        }}
      >
        {t("action")}
      </Button>
      {open ? (
        <Dialog open onOpenChange={(next) => (next || tools.editTimeOff.isPending ? undefined : setOpen(false))}>
          <DialogContent title={t("title")} size="md" data-scope="team">
            <form method="post" className="flex flex-col gap-4" onSubmit={submit} noValidate>
              <div className="grid gap-4 sm:grid-cols-2">
                <DayField label={t("start")} value={start} onChange={setStart} />
                <DayField label={t("end")} value={end} onChange={setEnd} />
              </div>
              {wrong ? (
                <Field invalid>
                  <FieldError>{t("wrong")}</FieldError>
                </Field>
              ) : null}
              <Field>
                <FieldLabel>{t("reason")}</FieldLabel>
                <Textarea dir="auto" maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} />
              </Field>
              {error ? <InlineAlert tone="danger" title={error} /> : null}
              <div className="sticky bottom-0 flex justify-end gap-2 bg-surface pt-2">
                <Button type="button" variant="secondary" onClick={() => setOpen(false)} disabled={tools.editTimeOff.isPending}>
                  {tCommon("cancel")}
                </Button>
                <Button type="submit" disabled={!start || !end || wrong || unchanged || tools.editTimeOff.isPending}>
                  {tCommon("save")}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
