"use client";

import { isSharedNotEnabled } from "@/api/errors";
import { CalendarDays, Flag, UserRound, UsersRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useMemo, useState, use } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { PillGroup } from "@/components/ui/pills";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { getPlannerToday } from "@/data/clock";
import type { ProjectTemplate } from "@/data/project-domain";
import { isValidProjectKey, normalizeProjectKey, PROJECT_KEY_MAX, suggestProjectKey } from "@/data/project-key";
import { useCreateProject, useProjectCreateLimits, useProjectDirectory, useProjectKeyAvailable } from "@/data/project-queries";
import { ProjectCreatePartialError } from "@/data/project-repositories";
import { RepositoryError } from "@/data/repositories";
import { projectHref } from "@/features/navigation/contexts";
import { useProjectDraft } from "../draft-persistence";
import { ProjectsLocalModeContext } from "../project-gate";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { dayToDate, useProjectFormat } from "../format";
import { projectSheetHref } from "./project-sheet-params";

/*
 * ?sheet=project-new (PJ-90): name, short description, start / end, "Start
 * from" template, owner line (independent project). The Team/Company
 * association row is shown disabled — "available in a later phase" (P3/P4).
 * Project key: suggested from the name until edited (project-key.ts rules),
 * format checked here, uniqueness through the repository (backend
 * authoritative later). Visibility: only Private — the backend handoff
 * contract defines no visibility field or values yet, so it is display-only
 * (not sent) and never bypasses membership or capabilities.
 * Create & invite opens the new project with the invite sheet; Undo discards.
 */

const TEMPLATES: readonly ProjectTemplate[] = ["blank", "kanban", "scrum", "product-launch", "website", "event"];

const toDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** Team seam (TM-06 "New team project"): the owning team, with its row label ("Owned by Design Team"). */
export interface NewProjectOwnerTeam {
  teamId: string;
  label: string;
}

export function NewProjectSheet({ onDone, ownerTeam }: { onDone: () => void; ownerTeam?: NewProjectOwnerTeam }) {
  const t = useTranslations("Projects.sheets");
  const local = use(ProjectsLocalModeContext);
  const router = useRouter();
  const format = useProjectFormat();
  const { create, discard } = useCreateProject();
  const today = getPlannerToday();
  // Created: the button keeps loading until the new project's page replaces the sheet.
  const [leaving, setLeaving] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(addDaysToDay(today, 60));
  const [template, setTemplate] = useState<ProjectTemplate>("blank");
  const limits = useProjectCreateLimits();
  const templateOff = (value: ProjectTemplate) => limits !== null && !limits.templates.includes(value);
  // A team owner the server cannot record: say so up front and keep Create off (never a silent independent project).
  const teamOwnerOff = ownerTeam !== undefined && limits !== null && !limits.teamOwner;
  // Kept until a definitive answer, so a resubmit after a timeout cannot create a second project.
  const [attemptId, setAttemptId] = useState(() => crypto.randomUUID());
  const [error, setError] = useState<string | null>(null);
  const [typedKey, setTypedKey] = useState<string | null>(null);
  const [keyTouched, setKeyTouched] = useState(false);
  const [takenKeys, setTakenKeys] = useState<readonly string[]>([]);
  const directory = useProjectDirectory();
  const knownKeys = useMemo(
    () => new Set([...(directory.data?.projects.map((project) => project.key) ?? []), ...takenKeys]),
    [directory.data, takenKeys],
  );
  const projectKey = typedKey ?? (name.trim() ? suggestProjectKey(name, (key) => knownKeys.has(key)) : "");
  const keyValid = isValidProjectKey(projectKey);
  const availability = useProjectKeyAvailable(projectKey, keyValid);
  const keyTaken = keyValid && (takenKeys.includes(projectKey) || availability.data === false);
  const keyError =
    keyTouched && !keyValid ? t("new.keyInvalid") : keyTaken ? t("new.keyTaken") : null;
  // Local tree only (inert online): the typed sheet survives reload / navigation / Update; Cancel and Create clear it.
  const draftValue = useMemo(() => ({ name, description, typedKey, start, end, template }), [name, description, typedKey, start, end, template]);
  const draft = useProjectDraft("new-project", {
    value: draftValue,
    empty: !name.trim() && !description.trim() && typedKey === null && start === today && end === addDaysToDay(today, 60) && template === "blank",
    onRestore: (saved) => {
      setName(saved.name);
      setDescription(saved.description);
      setTypedKey(saved.typedKey);
      setStart(saved.start);
      setEnd(saved.end);
      setTemplate(saved.template);
    },
  });
  const nameId = useId();
  const descriptionId = useId();
  const associationId = useId();

  const submit = () => {
    if (leaving || create.isPending) return;
    if (!name.trim()) return setError(t("new.nameRequired"));
    setKeyTouched(true);
    if (!keyValid || keyTaken) return setError(null);
    if (end < start) return setError(t("new.datesInvalid"));
    setError(null);
    create.mutate(
      {
        name,
        key: projectKey,
        description,
        startDate: start,
        endDate: end,
        template,
        attemptId,
        ...(ownerTeam ? { ownerTeamId: ownerTeam.teamId } : {}),
      },
      {
        onError: (cause) => {
          // The server answered (nothing was created): the next submit is a new attempt.
          if (cause instanceof RepositoryError) setAttemptId(crypto.randomUUID());
          if (cause instanceof ProjectCreatePartialError) {
            // The project exists: never offer to submit again (that would create a duplicate).
            toast({ title: t(cause.stage === "details" ? "new.partialDetails" : "new.partialRead", { name: cause.projectName }) });
            setLeaving(true);
            router.replace(cause.stage === "details" ? projectHref(cause.projectId, "settings") : "/projects");
          } else if (cause instanceof RepositoryError && cause.message === "key-taken")
            setTakenKeys((keys) => [...keys, projectKey]);
          else if (cause instanceof RepositoryError && cause.message === "key-format") setKeyTouched(true);
          else if (isSharedNotEnabled(cause)) setError(t("new.notEnabled"));
          else if (cause instanceof RepositoryError && cause.code === "unsupported")
            setError(t(cause.message === "template" ? "new.templateUnavailable" : "new.unavailable"));
          else setError(t("new.failed"));
        },
        onSuccess: (project) => {
          draft.clear();
          toast({
            title: t("new.created", { name: project.name }),
            // Live has no Undo (deletion needs the owner's password in Settings): no action that can only fail.
            ...(limits?.discard === false
              ? {}
              : {
                  action: {
                    label: t("new.undo"),
                    altText: t("new.undoAlt"),
                    onClick: () =>
                      discard.mutate(project.id, {
                        onSuccess: () => router.push("/projects"),
                        onError: () => toast({ title: t("new.undoUnavailable") }),
                      }),
                  },
                }),
          });
          // Replace (not close + push): closing goes Back, which would win the race and land on the opener.
          setLeaving(true);
          // On-device Projects have exactly one member: there is nothing to invite, so open the Project itself.
          if (local) router.replace(projectHref(project.id));
          else router.replace(projectSheetHref(projectHref(project.id), "", "project-invite"));
        },
      },
    );
  };

  return (
    <form method="post"
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label htmlFor={nameId} className="sr-only">
        {t("new.name")}
      </label>
      <Input
        id={nameId}
        dir="auto"
        value={name}
        onChange={(event) => setName(event.target.value)}
        placeholder={t("new.namePlaceholder")}
        autoFocus
      />
      <label htmlFor={descriptionId} className="sr-only">
        {t("new.description")}
      </label>
      <Textarea
        id={descriptionId}
        dir="auto"
        value={description}
        maxLength={140}
        onChange={(event) => setDescription(event.target.value)}
        placeholder={t("new.description")}
      />
      <Field invalid={keyError !== null}>
        <FieldLabel>{t("new.key")}</FieldLabel>
        <Input
          dir="ltr"
          value={projectKey}
          maxLength={PROJECT_KEY_MAX}
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          className="font-semibold tracking-wide"
          onChange={(event) => setTypedKey(normalizeProjectKey(event.target.value))}
          onBlur={() => setKeyTouched(true)}
        />
        <FieldDescription>{t("new.keyHelp")}</FieldDescription>
        {keyError ? <FieldError>{keyError}</FieldError> : null}
      </Field>
      <div className="flex flex-wrap gap-2">
        <DateChip
          icon={CalendarDays}
          label={t("new.startLabel")}
          text={t("new.start", { date: format.day(start) })}
          value={start}
          onChange={setStart}
        />
        <DateChip
          icon={Flag}
          label={t("new.endLabel")}
          text={t("new.end", { date: format.day(end) })}
          value={end}
          onChange={setEnd}
        />
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-sm font-bold text-fg">{t("new.template")}</p>
        <PillGroup
          label={t("new.template")}
          value={template}
          onValueChange={setTemplate}
          options={TEMPLATES.map((value) => ({ value, label: t(`new.templates.${value}`), disabled: templateOff(value) }))}
        />
        {TEMPLATES.some(templateOff) ? <p className="text-xs text-fg-muted">{t("new.templatesLimited")}</p> : null}
      </div>
      <Field>
        <FieldLabel>{t("new.visibility")}</FieldLabel>
        <RadioGroup value="private">
          <RadioGroupItem value="private" label={t("new.private")} description={local ? t("new.privateDescriptionLocal") : t("new.privateDescription")} />
        </RadioGroup>
        <FieldDescription>{local ? t("new.visibilityHintLocal") : t("new.visibilityHint")}</FieldDescription>
      </Field>
      <p className="flex min-h-11 items-center gap-2 rounded-row bg-subtle px-3 text-sm font-semibold text-fg">
        <Icon icon={UserRound} size={16} className="text-fg-secondary" />
        {t("new.owner")}
      </p>
      {ownerTeam ? (
        <p
          data-owner-team={ownerTeam.teamId}
          className="flex min-h-11 items-center gap-2 rounded-row bg-scope-soft px-3 text-sm font-semibold text-scope-deep"
        >
          <Icon icon={UsersRound} size={16} />
          <bdi>{ownerTeam.label}</bdi>
        </p>
      ) : (
        <div
          role="group"
          aria-disabled="true"
          aria-describedby={associationId}
          className="flex min-h-11 cursor-not-allowed items-center gap-2 rounded-row px-3 text-sm text-fg-muted inset-ring inset-ring-line"
        >
          <Icon icon={UsersRound} size={16} />
          <span className="min-w-0 flex-1">{t("new.association")}</span>
          <span id={associationId} className="text-xs">
            {t("new.associationHint")}
          </span>
        </div>
      )}
      {teamOwnerOff ? <InlineAlert tone="info" title={t("new.teamOwnerUnavailable")} /> : null}
      {error ? <InlineAlert tone="danger" title={error} /> : null}
      <div className="sheet-actions flex justify-end gap-2">
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            draft.clear();
            onDone();
          }}
        >
          {t("cancel")}
        </Button>
        <Button type="submit" loading={create.isPending || leaving} disabled={teamOwnerOff}>
          {local ? t("new.submitLocal") : t("new.submit")}
        </Button>
      </div>
    </form>
  );
}

function DateChip({
  icon,
  label,
  text,
  value,
  onChange,
}: {
  icon: typeof CalendarDays;
  label: string;
  text: string;
  value: string;
  onChange: (day: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${label}: ${text}`}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-pill bg-subtle px-3 text-xs font-semibold text-fg hover:bg-raised"
        >
          <Icon icon={icon} size={14} className="text-fg-secondary" />
          {text}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto" aria-label={label}>
        <DatePicker
          title={label}
          defaultValue={dayToDate(value)}
          onConfirm={(date) => {
            onChange(toDay(date));
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
