"use client";

import { Pencil, Trash2, UserMinus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import type { ActivityDetail, SocialPerson } from "@/data/social-domain";
import { useSocialMutation } from "@/data/social-queries";
import { useFlowErrorText } from "./flow-errors";

/*
 * Live organiser controls on the activity screen: edit date / place /
 * capacity (PATCH, If-Match from the current revision), edit and remove items
 * (soft delete with Undo = restore), remove a participant and change a role.
 * Shown only for the server's `manage` capability; the server stays the judge
 * and its reason (LAST_ORGANIZER, CAPACITY_BELOW_HELD, …) is shown as copy.
 */

/** "" → null (no limit); otherwise a whole number ≥ 1, else `undefined` (invalid). */
export function parseCapacity(value: string): number | null | undefined {
  const text = value.trim();
  if (!text) return null;
  if (!/^\d+$/.test(text)) return undefined;
  const n = Number(text);
  return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
}

export function EditActivity({ activity: a }: { activity: ActivityDetail }) {
  const t = useTranslations("SocialActivityFlow.edit");
  const tCommon = useTranslations("Social.common");
  const errorText = useFlowErrorText();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(a.title);
  const [place, setPlace] = useState(a.place);
  const [capacity, setCapacity] = useState(a.capacity === null ? "" : String(a.capacity));
  const [startDay, setStartDay] = useState(a.startDay);
  const [startTime, setStartTime] = useState(a.startTime ?? "");
  const [endDay, setEndDay] = useState(a.endDay);
  const save = useSocialMutation((repo, patch: Parameters<typeof repo.activityAdmin.edit>[1]) => repo.activityAdmin.edit(a.id, patch));
  const cap = parseCapacity(capacity);
  const order = endDay >= startDay;
  const valid = title.trim() !== "" && cap !== undefined && order && startDay !== "" && endDay !== "";
  const reset = () => {
    setTitle(a.title);
    setPlace(a.place);
    setCapacity(a.capacity === null ? "" : String(a.capacity));
    setStartDay(a.startDay);
    setStartTime(a.startTime ?? "");
    setEndDay(a.endDay);
    save.reset();
  };
  const submit = () => {
    if (!valid || cap === undefined) return;
    // Only what changed goes to the server.
    const patch: Parameters<typeof save.mutate>[0] = {};
    if (title.trim() !== a.title) patch.title = title;
    if (place.trim() !== a.place) patch.place = place;
    if (cap !== a.capacity) patch.capacity = cap;
    if (startDay !== a.startDay) patch.startDay = startDay;
    if (startTime !== (a.startTime ?? "")) patch.startTime = startTime || null;
    if (endDay !== a.endDay) patch.endDay = endDay;
    if (Object.keys(patch).length === 0) return setOpen(false);
    save.mutate(patch, {
      onSuccess: () => {
        toast({ title: t("saved"), tone: "success" });
        setOpen(false);
      },
    });
  };
  return (
    <>
      <Button variant="secondary" className="gap-2 self-start" aria-haspopup="dialog" onClick={() => (reset(), setOpen(true))}>
        <Icon icon={Pencil} size={16} />
        {t("button")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={t("title")}>
          <form
            method="post"
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <Field>
              <FieldLabel>{t("titleField")}</FieldLabel>
              <Input dir="auto" value={title} onChange={(e) => setTitle(e.target.value)} />
            </Field>
            <Field>
              <FieldLabel>{t("place")}</FieldLabel>
              <Input dir="auto" value={place} onChange={(e) => setPlace(e.target.value)} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field>
                <FieldLabel>{t("startDay")}</FieldLabel>
                <Input type="date" dir="ltr" value={startDay} onChange={(e) => setStartDay(e.target.value)} />
              </Field>
              <Field>
                <FieldLabel>{t("startTime")}</FieldLabel>
                <Input type="time" dir="ltr" value={startTime} onChange={(e) => setStartTime(e.target.value)} />
              </Field>
            </div>
            <Field>
              <FieldLabel>{t("endDay")}</FieldLabel>
              <Input type="date" dir="ltr" value={endDay} onChange={(e) => setEndDay(e.target.value)} />
              {!order ? <p role="alert" className="text-sm font-semibold text-danger-text">{t("endBeforeStart")}</p> : null}
            </Field>
            <Field>
              <FieldLabel>{t("capacity")}</FieldLabel>
              <Input inputMode="numeric" dir="ltr" value={capacity} onChange={(e) => setCapacity(e.target.value)} />
              <FieldDescription>{t("capacityHint")}</FieldDescription>
              {cap === undefined ? <p role="alert" className="text-sm font-semibold text-danger-text">{t("capacityInvalid")}</p> : null}
            </Field>
            {save.isError ? <p role="alert" className="text-sm font-semibold text-danger-text">{errorText(save.error)}</p> : null}
            <DialogFooter className="sheet-actions">
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                {tCommon("cancel")}
              </Button>
              <Button type="submit" disabled={!valid || save.isPending}>
                {t("save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Edit (itinerary / checklist title) and remove with Undo for one item. Managers get both; a checklist item
 * also passes its own capability (`canEdit` / `canDelete`: the server lets its author edit and remove it).
 * The server stays the judge either way.
 */
export function ItemControls({ activity: a, itemId, title, itinerary, canEdit, canDelete }: { activity: ActivityDetail; itemId: string; title: string; itinerary?: { day: string; time: string | null; place: string; note: string }; canEdit?: boolean; canDelete?: boolean }) {
  const t = useTranslations("SocialActivityFlow.item");
  const errorText = useFlowErrorText();
  const [editing, setEditing] = useState(false);
  const remove = useSocialMutation((repo, id: string) => repo.activityAdmin.deleteItem(a.id, id));
  const restore = useSocialMutation((repo, id: string) => repo.activityAdmin.restoreItem!(a.id, id));
  const manage = !!a.server?.manage;
  const mayEdit = canEdit ?? manage;
  const mayDelete = canDelete ?? manage;
  if (!mayEdit && !mayDelete) return null;
  const undo = () => restore.mutate(itemId, { onSuccess: () => toast({ title: t("restored"), tone: "success" }), onError: (e) => toast({ title: errorText(e), tone: "danger" }) });
  return (
    <span className="flex items-center gap-0.5">
      {mayEdit ? (
        <Button size="icon" variant="ghost" aria-label={t("edit", { title })} aria-haspopup="dialog" onClick={() => setEditing(true)}>
          <Icon icon={Pencil} size={16} />
        </Button>
      ) : null}
      {mayDelete ? (
        <Button
          size="icon"
          variant="ghost"
          className="text-danger-text"
          aria-label={t("remove", { title })}
          disabled={remove.isPending}
          onClick={() =>
            remove.mutate(itemId, {
              onSuccess: () => toast({ title: t("removed"), tone: "neutral", action: { label: t("undo"), altText: t("undoAlt"), onClick: undo } }),
              onError: (e) => toast({ title: errorText(e), tone: "danger" }),
            })
          }
        >
          <Icon icon={Trash2} size={16} />
        </Button>
      ) : null}
      {editing && mayEdit ? <ItemEditDialog activity={a} itemId={itemId} title={title} itinerary={itinerary} onClose={() => setEditing(false)} /> : null}
    </span>
  );
}

function ItemEditDialog({ activity: a, itemId, title, itinerary, onClose }: { activity: ActivityDetail; itemId: string; title: string; itinerary: { day: string; time: string | null; place: string; note: string } | undefined; onClose: () => void }) {
  const t = useTranslations("SocialActivityFlow.item");
  const tCommon = useTranslations("Social.common");
  const errorText = useFlowErrorText();
  const [name, setName] = useState(title);
  const [time, setTime] = useState(itinerary?.time ?? "");
  const [place, setPlace] = useState(itinerary?.place ?? "");
  const [note, setNote] = useState(itinerary?.note ?? "");
  const save = useSocialMutation((repo, patch: { title?: string; place?: string; note?: string; time?: string }) => repo.activityAdmin.editItem!(a.id, itemId, patch));
  const valid = name.trim() !== "" && (!itinerary || time.trim() !== "");
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("editTitle")}>
        <form
          method="post"
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid) return;
            const patch: { title?: string; place?: string; note?: string; time?: string } = { title: name };
            if (itinerary) Object.assign(patch, { place, note, time: time.trim() });
            save.mutate(patch, { onSuccess: () => (toast({ title: t("saved"), tone: "success" }), onClose()) });
          }}
        >
          <Field>
            <FieldLabel>{t("titleField")}</FieldLabel>
            <Input dir="auto" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          {itinerary ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <Field>
                  <FieldLabel>{t("time")}</FieldLabel>
                  <Input type="time" dir="ltr" value={time} onChange={(e) => setTime(e.target.value)} />
                </Field>
                <Field>
                  <FieldLabel>{t("place")}</FieldLabel>
                  <Input dir="auto" value={place} onChange={(e) => setPlace(e.target.value)} />
                </Field>
              </div>
              <Field>
                <FieldLabel>{t("note")}</FieldLabel>
                <Input dir="auto" value={note} onChange={(e) => setNote(e.target.value)} />
              </Field>
            </>
          ) : null}
          {save.isError ? <p role="alert" className="text-sm font-semibold text-danger-text">{errorText(save.error)}</p> : null}
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose}>
              {tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={!valid || save.isPending}>
              {t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Organiser-only: remove a participant and grant / take back the organiser role. */
export function ParticipantControls({ activity: a, person, organiser }: { activity: ActivityDetail; person: SocialPerson; organiser: boolean }) {
  const t = useTranslations("SocialActivityFlow.people");
  const errorText = useFlowErrorText();
  const [removing, setRemoving] = useState(false);
  const role = useSocialMutation((repo, value: boolean) => repo.activityAdmin.setOrganiser(a.id, person.id, value));
  const remove = useSocialMutation((repo) => repo.activityAdmin.removeParticipant(a.id, person.id));
  if (!a.server?.manage || a.server.state !== "planned" || person.id === "me" || person.id === "") return null;
  const name = person.name || "—";
  return (
    <span className="flex flex-wrap items-center gap-1">
      <Button
        size="sm"
        variant="ghost"
        disabled={role.isPending}
        onClick={() => role.mutate(!organiser, { onSuccess: () => toast({ title: t("roleSaved") }), onError: (e) => toast({ title: errorText(e), tone: "danger" }) })}
      >
        {organiser ? t("removeOrganiser") : t("makeOrganiser")}
      </Button>
      <Button size="icon" variant="ghost" className="text-danger-text" aria-label={t("remove", { name })} aria-haspopup="dialog" onClick={() => setRemoving(true)}>
        <Icon icon={UserMinus} size={16} />
      </Button>
      <ConfirmDialog
        open={removing}
        onOpenChange={(open) => (open ? undefined : (setRemoving(false), remove.reset()))}
        tone="destructive"
        title={t("removeTitle", { name })}
        description={t("removeBody")}
        confirmLabel={t("removeConfirm")}
        error={remove.isError ? errorText(remove.error) : undefined}
        onConfirm={() =>
          remove.mutateAsync().then(() => {
            toast({ title: t("removed") });
            setRemoving(false);
          })
        }
      />
    </span>
  );
}
