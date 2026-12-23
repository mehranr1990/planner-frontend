"use client";

import { CalendarClock, EyeOff, Eye, UserMinus, UserPlus, XCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { InlineAlert, InlineAlertAction } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import type { MeetingDetail } from "@/data/messaging-domain";
import { useInvitable } from "@/data/messaging-queries";
import type { BusyVisibility, MeetingControl, OrganizerInvitation } from "@/data/shared/sh4a";
import {
  useSh4aBusyVisibility,
  useSh4aCancel,
  useSh4aControl,
  useSh4aInvitations,
  useSh4aInvite,
  useSh4aMembers,
  useSh4aRemoveMember,
  useSh4aReschedule,
  useSh4aRevoke,
} from "@/data/shared/sh4a-queries";
import { useShared } from "@/data/shared/use-shared";
import { cn } from "@/lib/cn";
import { instantAtTime } from "@/lib/dates/clock-time";
import { useMsgFormat } from "../../format";
import { useSh4aErrorText } from "./sh4a-error-text";

/*
 * SH-4a · organiser controls of /messages/meetings/[id] (mounted by MeetingPage): reschedule and cancel
 * (PATCH), invitations (list · invite · revoke), people (remove) and busy visibility (consent, OD-12).
 * Everything the server decides (role, source, canceled meeting) is read first; organiser-only controls
 * are not offered to others, and a refusal that still arrives is worded from its status.
 */

export function Sh4aMeetingControls({ meeting }: { meeting: MeetingDetail }) {
  const t = useTranslations("SharedSh4a");
  const shared = useShared();
  const control = useSh4aControl(meeting.id, shared !== undefined);
  if (!shared) return null;
  if (control.isPending) return <p role="status" className="rounded-[28px] bg-surface p-4 text-sm text-fg-secondary shadow-island">{t("loading")}</p>;
  if (control.isError)
    return (
      <section aria-label={t("title")} className="rounded-[28px] bg-surface p-4 shadow-island">
        <InlineAlert tone="danger" title={t("loadFailed")} action={<InlineAlertAction onClick={() => void control.refetch()}>{t("retry")}</InlineAlertAction>} />
      </section>
    );
  if (!control.data) return null;
  return <ControlsBody meeting={meeting} control={control.data} />;
}

function ControlsBody({ meeting, control }: { meeting: MeetingDetail; control: MeetingControl }) {
  const t = useTranslations("SharedSh4a");
  const organiser = control.myRole === "ORGANIZER";
  const canceled = control.state === "CANCELED";
  return (
    <section aria-labelledby="sh4a-title" className="flex flex-col gap-4 rounded-[28px] bg-surface p-4 shadow-island">
      <h2 id="sh4a-title" className="type-title">
        {t("title")}
      </h2>
      {canceled ? <InlineAlert tone="warning" title={t("canceledTitle")} description={t("canceledBody")} /> : null}
      {!organiser ? <p className="text-sm text-fg-secondary">{t("organiserOnly")}</p> : null}
      <ScheduleSection control={control} />
      {organiser ? <InvitationsSection meeting={meeting} control={control} /> : null}
      <PeopleSection control={control} />
      {organiser && control.source ? <BusySection control={control} /> : null}
    </section>
  );
}

function useMeetingDay() {
  const f = useMsgFormat();
  return (date: string) => f.date(instantAtTime(date, "12:00"), "full");
}

function ScheduleSection({ control }: { control: MeetingControl }) {
  const t = useTranslations("SharedSh4a.schedule");
  const dayLabel = useMeetingDay();
  const text = useSh4aErrorText();
  const cancel = useSh4aCancel(control.id);
  const [rescheduling, setRescheduling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const canManage = control.canManage && control.state === "ACTIVE";
  const schedule = control.schedule;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-bold">{t("heading")}</h3>
      <p className="text-sm text-fg-secondary">
        {schedule.kind === "TIMED" ? (
          <>
            {dayLabel(schedule.date)} · <span dir="ltr">{schedule.start} – {schedule.end}</span> · <span dir="ltr">{schedule.timezone}</span>
          </>
        ) : (
          <>
            {dayLabel(schedule.startDate)} – {dayLabel(schedule.endDate)} · {t("allDay")}
          </>
        )}
      </p>
      {canManage ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={schedule.kind !== "TIMED"} aria-haspopup="dialog" onClick={() => setRescheduling(true)}>
            <Icon icon={CalendarClock} size={16} />
            {t("reschedule")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => { setCancelError(null); setCancelOpen(true); }}>
            <Icon icon={XCircle} size={16} />
            {t("cancel")}
          </Button>
        </div>
      ) : null}
      {canManage && schedule.kind !== "TIMED" ? <p className="text-xs text-fg-secondary">{t("allDayNote")}</p> : null}
      {rescheduling ? <RescheduleDialog control={control} onClose={() => setRescheduling(false)} /> : null}
      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        tone="destructive"
        icon={XCircle}
        title={t("cancelTitle")}
        description={t("cancelBody")}
        confirmLabel={t("cancelConfirm")}
        cancelLabel={t("keep")}
        error={cancelError}
        onConfirm={async () => {
          setCancelError(null);
          try {
            await cancel.mutateAsync();
            toast({ title: t("canceledToast") });
          } catch (error) {
            setCancelError(text(error));
            throw error;
          }
        }}
      />
    </div>
  );
}

function RescheduleDialog({ control, onClose }: { control: MeetingControl; onClose: () => void }) {
  const t = useTranslations("SharedSh4a.schedule");
  const text = useSh4aErrorText();
  const schedule = control.schedule.kind === "TIMED" ? control.schedule : null;
  const [date, setDate] = useState(schedule?.date ?? "");
  const [start, setStart] = useState(schedule?.start ?? "09:00");
  const [end, setEnd] = useState(schedule?.end ?? "10:00");
  const [error, setError] = useState<string | null>(null);
  const reschedule = useSh4aReschedule(control.id);
  const invalidTime = end <= start;
  return (
    <Dialog open onOpenChange={(open) => !open && !reschedule.isPending && onClose()}>
      <DialogContent title={t("rescheduleTitle")} description={schedule ? t("zoneNote", { zone: schedule.timezone }) : undefined}>
        <form
          method="post"
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!date || invalidTime || reschedule.isPending) return;
            setError(null);
            // No automatic retry: a 409 means someone else changed the meeting — the page re-reads it and the organiser decides.
            reschedule.mutate({ date, start, end }, { onSuccess: () => { toast({ title: t("rescheduled") }); onClose(); }, onError: (e) => setError(text(e)) });
          }}
        >
          <label className="flex flex-col gap-1 text-xs font-semibold">
            {t("date")}
            <Input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} dir="ltr" required />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-xs font-semibold">
              {t("start")}
              <Input type="time" value={start} onChange={(e) => setStart(e.target.value)} dir="ltr" required />
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold">
              {t("end")}
              <Input type="time" value={end} onChange={(e) => setEnd(e.target.value)} dir="ltr" invalid={invalidTime} required />
            </label>
          </div>
          {invalidTime ? <p role="alert" className="text-xs text-danger-text">{t("endBeforeStart")}</p> : null}
          {error ? <InlineAlert tone="danger" title={error} /> : null}
          <DialogFooter className="sheet-actions">
            <Button type="submit" disabled={!date || invalidTime} loading={reschedule.isPending}>
              {t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const STATE_TONE: Record<OrganizerInvitation["state"], string> = {
  PENDING: "bg-warning-soft text-warning-text",
  ACCEPTED: "bg-success-soft text-success-text",
  TENTATIVE: "bg-info-soft text-info-text",
  DECLINED: "bg-subtle text-fg-secondary",
  REVOKED: "bg-subtle text-fg-secondary line-through",
  EXPIRED: "bg-subtle text-fg-secondary",
  UNAVAILABLE: "bg-subtle text-fg-secondary",
};

function InvitationsSection({ meeting, control }: { meeting: MeetingDetail; control: MeetingControl }) {
  const t = useTranslations("SharedSh4a.invitations");
  const text = useSh4aErrorText();
  const f = useMsgFormat();
  const list = useSh4aInvitations(control.id, true);
  const revoke = useSh4aRevoke(control.id);
  const [inviting, setInviting] = useState(false);
  const [target, setTarget] = useState<OrganizerInvitation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const writable = control.state === "ACTIVE" && control.canManage;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h3 className="flex-1 text-sm font-bold">{t("heading")}</h3>
        {writable ? (
          <Button size="sm" variant="secondary" aria-haspopup="dialog" onClick={() => setInviting(true)}>
            <Icon icon={UserPlus} size={16} />
            {t("invite")}
          </Button>
        ) : null}
      </div>
      {list.isPending ? <p role="status" className="text-sm text-fg-secondary">{t("loading")}</p> : null}
      {list.isError ? <InlineAlert tone="danger" title={text(list.error)} action={<InlineAlertAction onClick={() => void list.refetch()}>{t("retry")}</InlineAlertAction>} /> : null}
      {list.data?.length === 0 ? <p className="text-sm text-fg-secondary">{t("empty")}</p> : null}
      <ul className="flex flex-col gap-1.5">
        {(list.data ?? []).map((row) => (
          <li key={row.id} className="flex flex-wrap items-center gap-2 rounded-2xl bg-subtle p-3 text-sm">
            <span className="min-w-0 flex-1">
              <bdi className="font-semibold">{row.recipientName || t("unknownPerson")}</bdi>
              <span className="block text-xs text-fg-secondary">{t("expires", { date: f.date(row.expiresAt, "short") })}</span>
            </span>
            <span className={cn("inline-flex h-7 items-center rounded-pill px-3 text-xs font-bold", STATE_TONE[row.state])}>{t(`state.${row.state}`)}</span>
            {writable && (row.state === "PENDING" || row.state === "ACCEPTED" || row.state === "TENTATIVE") ? (
              <Button size="sm" variant="ghost" onClick={() => { setError(null); setTarget(row); }}>
                {t("revoke")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {inviting ? <InviteDialog meeting={meeting} control={control} invitations={list.data ?? []} onClose={() => setInviting(false)} /> : null}
      <ConfirmDialog
        open={target !== null}
        onOpenChange={(open) => !open && setTarget(null)}
        tone="destructive"
        icon={UserMinus}
        title={t("revokeTitle", { name: target?.recipientName || t("unknownPerson") })}
        description={target && target.state !== "PENDING" ? t("revokeAcceptedBody") : t("revokeBody")}
        confirmLabel={t("revokeConfirm")}
        error={error}
        onConfirm={async () => {
          if (!target) return;
          setError(null);
          try {
            await revoke.mutateAsync({ id: target.id, revision: target.revision });
            toast({ title: t("revoked") });
          } catch (e) {
            setError(text(e));
            throw e;
          }
        }}
      />
    </div>
  );
}

function InviteDialog({ meeting, control, invitations, onClose }: { meeting: MeetingDetail; control: MeetingControl; invitations: OrganizerInvitation[]; onClose: () => void }) {
  const t = useTranslations("SharedSh4a.invitations");
  const text = useSh4aErrorText();
  const invitable = useInvitable(control.source ? meeting.source : undefined);
  const members = useSh4aMembers(control.id, true);
  const invite = useSh4aInvite(control.id);
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One attempt id per person: a retry after a failure replays the same Idempotency-Key.
  const attempts = useRef(new Map<string, string>());
  // Already-participating people are not offered (the server would answer 409); a pending invite is replaced by a new one.
  const participating = new Set((members.data ?? []).map((member) => member.actorId));
  const pending = new Set(invitations.filter((row) => row.state === "PENDING").map((row) => row.recipientActorId));
  const people = (invitable.data ?? []).filter((person) => !participating.has(person.id));
  const submit = async () => {
    setBusy(true);
    setError(null);
    const left = [...picked];
    try {
      for (const actorId of picked) {
        let attemptId = attempts.current.get(actorId);
        if (!attemptId) attempts.current.set(actorId, (attemptId = crypto.randomUUID()));
        await invite.mutateAsync({ actorId, attemptId });
        left.splice(left.indexOf(actorId), 1);
      }
      toast({ title: t("invited", { count: picked.length }) });
      onClose();
    } catch (e) {
      setPicked(left);
      setError(text(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent title={t("inviteTitle")} description={t("inviteHint")}>
        <fieldset className="flex flex-col gap-1">
          <legend className="sr-only">{t("inviteTitle")}</legend>
          {invitable.isPending || members.isPending ? <p role="status" className="text-sm text-fg-secondary">{t("loading")}</p> : null}
          {invitable.isError || members.isError ? <InlineAlert tone="danger" title={text(invitable.error ?? members.error)} /> : null}
          {!control.source ? <p className="text-sm text-fg-secondary">{t("personalNote")}</p> : null}
          <ul className="flex max-h-60 flex-col gap-1 overflow-y-auto rounded-2xl bg-subtle p-2">
            {people.map((person) => (
              <li key={person.id}>
                <label className="flex items-center gap-2 rounded-xl p-1.5 text-sm">
                  <Checkbox checked={picked.includes(person.id)} disabled={pending.has(person.id)} onCheckedChange={(on) => setPicked((list) => (on === true ? [...list, person.id] : list.filter((id) => id !== person.id)))} />
                  <bdi className="flex-1">{person.name}</bdi>
                  {pending.has(person.id) ? <span className="text-xs text-fg-secondary">{t("replaces")}</span> : null}
                </label>
              </li>
            ))}
            {invitable.data && people.length === 0 ? <li className="p-1.5 text-sm text-fg-secondary">{t("nobody")}</li> : null}
          </ul>
        </fieldset>
        {error ? <InlineAlert tone="danger" title={error} /> : null}
        <DialogFooter className="sheet-actions">
          <Button disabled={picked.length === 0} loading={busy} onClick={() => void submit()}>
            {t("send", { count: picked.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PeopleSection({ control }: { control: MeetingControl }) {
  const t = useTranslations("SharedSh4a.people");
  const text = useSh4aErrorText();
  const members = useSh4aMembers(control.id, true);
  const remove = useSh4aRemoveMember(control.id);
  const [target, setTarget] = useState<{ memberId: string; revision: number; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const writable = control.state === "ACTIVE" && control.canManage;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-bold">{t("heading")}</h3>
      {members.isPending ? <p role="status" className="text-sm text-fg-secondary">{t("loading")}</p> : null}
      {members.isError ? <InlineAlert tone="danger" title={text(members.error)} action={<InlineAlertAction onClick={() => void members.refetch()}>{t("retry")}</InlineAlertAction>} /> : null}
      <ul className="flex flex-col gap-1.5">
        {(members.data ?? []).map((member) => (
          <li key={member.memberId} className="flex items-center gap-2 rounded-2xl bg-subtle p-3 text-sm">
            <bdi className="min-w-0 flex-1 truncate font-semibold">{member.name || t("unknownPerson")}</bdi>
            <span className="text-xs text-fg-secondary">{member.role === "ORGANIZER" ? t("organiser") : t("participant")}</span>
            {/* The organiser cannot be removed, and nobody removes themselves here (leaving is not offered). */}
            {writable && member.role !== "ORGANIZER" && !member.isMe ? (
              <Button size="sm" variant="ghost" onClick={() => { setError(null); setTarget({ memberId: member.memberId, revision: member.revision, name: member.name }); }}>
                <Icon icon={UserMinus} size={16} />
                {t("remove")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={target !== null}
        onOpenChange={(open) => !open && setTarget(null)}
        tone="destructive"
        icon={UserMinus}
        title={t("removeTitle", { name: target?.name || t("unknownPerson") })}
        description={t("removeBody")}
        confirmLabel={t("removeConfirm")}
        error={error}
        onConfirm={async () => {
          if (!target) return;
          setError(null);
          try {
            await remove.mutateAsync({ memberId: target.memberId, revision: target.revision });
            toast({ title: t("removed") });
          } catch (e) {
            setError(text(e));
            throw e;
          }
        }}
      />
    </div>
  );
}

function BusySection({ control }: { control: MeetingControl }) {
  const t = useTranslations("SharedSh4a.busy");
  const text = useSh4aErrorText();
  const save = useSh4aBusyVisibility(control.id);
  /** The setting and revision exactly as the server serves them (re-read after every save or conflict). */
  const known = control.busy;
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const writable = control.state === "ACTIVE" && control.canManage;
  const apply = async (visibility: BusyVisibility) => {
    setError(null);
    try {
      if (!known) throw new Error("busy-visibility revision not served");
      const answer = await save.mutateAsync({ visibility, revision: known.revision });
      toast({ title: t(answer.visibility === "SOURCE" ? "nowShared" : "nowHidden") });
    } catch (e) {
      setError(text(e));
      throw e;
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-bold">{t("heading")}</h3>
      <p className="text-sm text-fg-secondary">{t("explain")}</p>
      <p className="text-xs font-semibold" data-testid="busy-state">
        {known ? t(known.visibility === "SOURCE" ? "stateShared" : "stateHidden") : t("stateUnknown")}
      </p>
      {writable && known ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={known?.visibility === "SOURCE"} loading={save.isPending} onClick={() => { setError(null); setConfirm(true); }}>
            <Icon icon={Eye} size={16} />
            {t("share")}
          </Button>
          <Button size="sm" variant="ghost" disabled={known?.visibility === "NONE"} loading={save.isPending} onClick={() => void apply("NONE").catch(() => undefined)}>
            <Icon icon={EyeOff} size={16} />
            {t("hide")}
          </Button>
        </div>
      ) : null}
      {error && !confirm ? <InlineAlert tone="danger" title={error} /> : null}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        icon={Eye}
        title={t("confirmTitle")}
        description={t("confirmBody")}
        confirmLabel={t("confirmShare")}
        error={error}
        onConfirm={() => apply("SOURCE")}
      />
    </div>
  );
}
