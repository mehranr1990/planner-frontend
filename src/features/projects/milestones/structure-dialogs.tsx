"use client";

import { CalendarDays, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState, type FormEvent } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectItem } from "@/components/ui/select";
import type { ProjectPhase } from "@/data/project-domain";
import { RepositoryError } from "@/data/repositories";
import { usePreferences } from "@/features/preferences/use-preferences";
import { dayToLocalDate, localDateToDay } from "@/lib/dates/clock-time";
import { formatDate } from "@/lib/dates/format";

/*
 * PRJ-1 · Phase and milestone forms (Manager+). Both are real saves: the dialog stays open with the server's
 * reason when a save fails, and nothing is reported as done before the repository resolves. Dates are optional;
 * an end before the start is refused here and by the repository. A phase is created with its default section,
 * so a first task can be added to it straight away.
 */

const NO_PHASE = "none";

/** What a failed structure write means for the person (never the raw server text). */
export function useStructureError() {
  const t = useTranslations("Milestones.structure.error");
  return (error: unknown): string => {
    if (error instanceof RepositoryError) {
      if (error.code === "conflict") return error.message === "in-use" ? t("inUse") : t("conflict");
      if (error.code === "forbidden") return t("forbidden");
      if (error.code === "invalid") return t("invalid");
      if (error.code === "not-found") return t("gone");
    }
    return t("failed");
  };
}

export function DayField({ label, value, onChange }: { label: string; value: string | null; onChange: (day: string | null) => void }) {
  const t = useTranslations("Milestones.structure");
  const { locale, digits, calendar } = usePreferences();
  const [open, setOpen] = useState(false);
  const date = value ? dayToLocalDate(value) : new Date();
  const text = value ? formatDate(date, "full", { calendar, locale, digits }) : t("noDate");
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-semibold text-fg">{label}</span>
      <div className="flex items-center gap-2">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button type="button" variant="secondary" className="min-w-0 flex-1 justify-start gap-2 bg-subtle" aria-label={`${label}: ${text}`}>
              <Icon icon={CalendarDays} size={16} />
              <span className="truncate">{text}</span>
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" aria-label={label} className="w-auto" data-scope="project">
            <DatePicker
              title={label}
              defaultValue={date}
              onConfirm={(picked) => {
                onChange(localDateToDay(picked));
                setOpen(false);
              }}
            />
          </PopoverContent>
        </Popover>
        {value ? (
          <Button type="button" variant="ghost" size="icon" aria-label={t("clearDate", { label })} onClick={() => onChange(null)}>
            <Icon icon={X} size={16} />
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export interface PhaseDialogProps {
  /** Present when editing; absent for a new phase. */
  phase?: ProjectPhase;
  onClose: () => void;
  onSave: (input: { name: string; start: string | null; end: string | null }) => Promise<unknown>;
}

export function PhaseDialog({ phase, onClose, onSave }: PhaseDialogProps) {
  const t = useTranslations("Milestones.structure.phase");
  const tCommon = useTranslations("Common");
  const message = useStructureError();
  const errorId = useId();
  const [name, setName] = useState(phase?.name ?? "");
  const [start, setStart] = useState<string | null>(phase?.start ?? null);
  const [end, setEnd] = useState<string | null>(phase?.end ?? null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const datesWrong = Boolean(start && end && end < start);
  const invalid = !name.trim() || name.trim().length > 200 || datesWrong;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending || invalid) return;
    setPending(true);
    setError(null);
    try {
      await onSave({ name: name.trim(), start, end });
      onClose();
    } catch (caught) {
      setError(message(caught));
      setPending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open || pending ? undefined : onClose())}>
      <DialogContent title={phase ? t("editTitle") : t("newTitle")} size="md" data-scope="project">
        <form method="post" className="flex flex-col gap-4" onSubmit={submit} noValidate>
          <Field required>
            <FieldLabel>{t("name")}</FieldLabel>
            <Input dir="auto" value={name} maxLength={200} onChange={(event) => setName(event.target.value)} autoFocus />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <DayField label={t("start")} value={start} onChange={setStart} />
            <DayField label={t("end")} value={end} onChange={setEnd} />
          </div>
          {datesWrong ? (
            <Field invalid>
              <FieldError>{t("datesWrong")}</FieldError>
            </Field>
          ) : null}
          {!phase ? <p className="text-xs font-medium text-fg-secondary">{t("sectionNote")}</p> : null}
          {error ? <InlineAlert tone="danger" title={error} /> : null}
          <div id={errorId} className="sticky bottom-0 flex justify-end gap-2 bg-surface pt-2">
            <Button type="button" variant="secondary" onClick={onClose} disabled={pending}>
              {tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={invalid || pending}>
              {phase ? tCommon("save") : t("create")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export interface TaskDatesDialogProps {
  /** Tint of the dialog (a Team task keeps the Team colour). */
  scope?: "project" | "team";
  start: string | null;
  due: string | null;
  onClose: () => void;
  /** Saves both days in one schedule write; rejects with the repository's reason. */
  onSave: (input: { start: string | null; due: string | null }) => Promise<unknown>;
}

/** PRJ-1 · a task's planned start and due day (the Timeline and Gantt place it from these). */
export function TaskDatesDialog({ start: initialStart, due: initialDue, onClose, onSave, scope = "project" }: TaskDatesDialogProps) {
  const t = useTranslations("Milestones.structure.taskDates");
  const tCommon = useTranslations("Common");
  const message = useStructureError();
  const [start, setStart] = useState<string | null>(initialStart);
  const [due, setDue] = useState<string | null>(initialDue);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wrong = Boolean(start && due && due < start);
  const unchanged = start === initialStart && due === initialDue;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending || wrong || unchanged) return;
    setPending(true);
    setError(null);
    try {
      await onSave({ start, due });
      onClose();
    } catch (caught) {
      setError(message(caught));
      setPending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open || pending ? undefined : onClose())}>
      <DialogContent title={t("title")} size="md" data-scope={scope}>
        <form method="post" className="flex flex-col gap-4" onSubmit={submit} noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <DayField label={t("start")} value={start} onChange={setStart} />
            <DayField label={t("due")} value={due} onChange={setDue} />
          </div>
          {wrong ? (
            <Field invalid>
              <FieldError>{t("wrong")}</FieldError>
            </Field>
          ) : null}
          <p className="text-xs font-medium text-fg-secondary">{t("note")}</p>
          {error ? <InlineAlert tone="danger" title={error} /> : null}
          <div className="sticky bottom-0 flex justify-end gap-2 bg-surface pt-2">
            <Button type="button" variant="secondary" onClick={onClose} disabled={pending}>
              {tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={wrong || unchanged || pending}>
              {tCommon("save")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export interface MilestoneCreateDialogProps {
  phases: readonly ProjectPhase[];
  onClose: () => void;
  onSave: (input: { title: string; phaseId: string | null; due: string | null }) => Promise<unknown>;
}

export function MilestoneCreateDialog({ phases, onClose, onSave }: MilestoneCreateDialogProps) {
  const t = useTranslations("Milestones.structure.milestone");
  const tCommon = useTranslations("Common");
  const message = useStructureError();
  const [title, setTitle] = useState("");
  const [phaseId, setPhaseId] = useState(NO_PHASE);
  const [due, setDue] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invalid = !title.trim() || title.trim().length > 200;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending || invalid) return;
    setPending(true);
    setError(null);
    try {
      await onSave({ title: title.trim(), phaseId: phaseId === NO_PHASE ? null : phaseId, due });
      onClose();
    } catch (caught) {
      setError(message(caught));
      setPending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open || pending ? undefined : onClose())}>
      <DialogContent title={t("newTitle")} size="md" data-scope="project">
        <form method="post" className="flex flex-col gap-4" onSubmit={submit} noValidate>
          <Field required>
            <FieldLabel>{t("name")}</FieldLabel>
            <Input dir="auto" value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} autoFocus />
          </Field>
          <Field>
            <FieldLabel>{t("phase")}</FieldLabel>
            <Select value={phaseId} onValueChange={setPhaseId}>
              <SelectItem value={NO_PHASE}>{t("noPhase")}</SelectItem>
              {phases.map((phase) => (
                <SelectItem key={phase.id} value={phase.id}>
                  <bdi>{phase.name}</bdi>
                </SelectItem>
              ))}
            </Select>
          </Field>
          <DayField label={t("due")} value={due} onChange={setDue} />
          {error ? <InlineAlert tone="danger" title={error} /> : null}
          <div className="sticky bottom-0 flex justify-end gap-2 bg-surface pt-2">
            <Button type="button" variant="secondary" onClick={onClose} disabled={pending}>
              {tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={invalid || pending}>
              {t("create")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
