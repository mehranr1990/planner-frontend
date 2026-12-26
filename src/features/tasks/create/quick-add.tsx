"use client";
import { useEffectiveConfiguration } from "@/features/personal/use-effective-configuration";
import { TaskAvailabilityNotice } from "@/features/personal/task-module-boundary";

import { Plus } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { PillGroup } from "@/components/ui/pills";
import { toast } from "@/components/ui/toast";
import { getPlannerToday } from "@/data/clock";
import { useAreas, useCreateTask, useRemoveTasks, useCaptureInbox } from "@/data/queries";
import { useRepositories } from "@/data/provider";
import { useMutation } from "@tanstack/react-query";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import { RuntimeError } from "@/features/personal-runtime/runtime-ui";
import { NewCalendarEventForm } from "@/features/calendar/event-dialog";
import { stagePrivateDraft } from "@/features/personal-runtime/private-drafts";
import { RepositoryError, type NewTaskInput } from "@/data/repositories";
import { useTaskFieldSupport } from "@/data/task-capabilities";
import { isLocalTree } from "@/api/local-tree";
import { moduleForSheet, personalModuleHref } from "@/features/planner-settings/modules";
import { isModuleVisible } from "@/features/planner-settings/planner-settings";
import { usePlannerSettings } from "@/features/planner-settings/use-planner-settings";
import { consumeOpenedSheet, QUICK_ADD_TEXT_PARAM, sheetHref, type SheetId } from "@/features/sheets/sheet-params";
import { quickParse } from "../domain/quick-parse";
import { Kbd } from "../list/task-parts";
import { useTasksFormat } from "../ui/use-tasks-format";
import { taskCreateHref } from "./create-draft";
import { dayLabel, ParsedChips } from "./parsed-chips";
import { useTaskSaveError } from "../use-task-save-error";

/*
 * Universal Quick Add (P18 · H, PM01 centre +): one line, parsed live, Enter
 * saves to the chosen type. Task (default) creates through the data seam;
 * without a date it lands on Today's Unscheduled list. Details (Ctrl+Enter)
 * escalates to the full Task Create page with the parsed values. Event and
 * Inbox continue in their screens, Note and Expense in their sheets (Expense
 * only while Finance is visible).
 */

type QuickAddType = "task" | "event" | "note" | "expense" | "habit" | "goal" | "inbox";

const TYPES: readonly { id: QuickAddType; sheet?: SheetId }[] = [
  { id: "task" },
  { id: "event" },
  { id: "note", sheet: "note" },
  { id: "expense", sheet: "expense" },
  { id: "habit", sheet: "habit" },
  { id: "goal", sheet: "goal" },
  { id: "inbox" },
];

export function QuickAdd({ onClose, initialText = "" }: { onClose(): void; /** Prefilled line (Voice capture → Create task). */ initialText?: string }) {
  const t = useTranslations("Tasks.quickAdd");
  const tUndo = useTranslations("Tasks.undo");
  const tCreate = useTranslations("Tasks.create");
  const tr = useTranslations("Personal.runtime");
  const { personalGap } = useRepositories();
  const capture = useCaptureInbox();
  const router = useRouter();
  const pathname = usePathname();
  const settings = usePlannerSettings();
  const config=useEffectiveConfiguration();
  const format = useTasksFormat();
  const { data: areas } = useAreas();
  const create = useCreateTask();
  const remove = useRemoveTasks();
  const today = getPlannerToday();
  const [value, setValue] = useState(initialText);
  const [type, setType] = useState<QuickAddType>("task");
  const [error, setError] = useState(false);
  const [eventForm, setEventForm] = useState(false);
  const [acceptedParse, setAcceptedParse] = useState<{rawText:string;title:string;scheduledDate:string|null}|null>(null);
  const serverParse = useMutation({mutationFn:()=>personalGap!.captures.createParse({body:{text:value,timezone:getPlannerTimeZone()}}),retry:false});
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();

  const support = useTaskFieldSupport();
  const saveError = useTaskSaveError();
  // Live API: no Task area, so no area chip is parsed (it could not be saved).
  const parsed = useMemo(
    () => { const local=quickParse(value, today, { areas: support.area ? areas : [] }); return acceptedParse?.rawText===value?{...local,title:acceptedParse.title,date:acceptedParse.scheduledDate??undefined}:local; },
    [value, today, areas, support.area, acceptedParse],
  );
  // Six tiles. Event needs the live calendar form to be filled in place, so without it (offline, mock) the Inbox takes its slot
  // instead of sending the person to another page; Inbox is dropped when Event is there.
  const eventInPlace = Boolean(personalGap) && !isLocalTree();
  const types = TYPES.filter(({ id, sheet }) => {
    if (id === "event" && !eventInPlace) return false;
    if (id === "inbox" && eventInPlace) return false;
    const owner = sheet ? moduleForSheet(sheet) : null;
    return owner === null || isModuleVisible(settings, owner);
  });
  const current = types.find((option) => option.id === type) ?? types[0]!;

  /** Where creation started: the page under the sheet. */
  const origin = () => sheetHref(pathname, window.location.search, null);

  const details = () => {
    // Replace the sheet's history entry: Back from Task Create returns to the page, not the sheet.
    consumeOpenedSheet();
    router.replace(
      taskCreateHref(
        {
          title: parsed.title,
          date: parsed.date ?? (parsed.time ? today : null),
          time: parsed.time ?? null,
          durationMinutes: parsed.durationMinutes ?? null,
          priority: parsed.priority ?? null,
          areaId: parsed.area?.id ?? null,
        },
        origin(),
      ),
    );
  };

  const saveTask = () => {
    if(!config.tasksEnabled)return;
    const title = parsed.title.trim();
    if (!title) {
      setError(true);
      return;
    }
    // No date → Today's Unscheduled (P18 · H).
    const date = parsed.date ?? today;
    const input: NewTaskInput = {
      title,
      date,
      time: parsed.time ?? null,
      ...(parsed.priority ? { priority: parsed.priority } : {}),
      durationMinutes: parsed.durationMinutes ?? settings.planning.defaultDurationMinutes,
      ...(support.energy ? { energy: settings.planning.defaultEnergy } : {}),
      ...(support.area ? { area: parsed.area ?? null } : {}),
    };
    create.mutate(
      input,
      {
        onSuccess: (task) => {
          const when = [dayLabel(format, date, today), parsed.time ? format.clock(parsed.time) : null].filter(Boolean).join(" · ");
          toast({
            tone: "success",
            title: t("created", { when }),
            description: <bdi>{task.title}</bdi>,
            action: {
              label: tUndo("action"),
              altText: t("undoAlt"),
              onClick: () =>
                remove.mutate({ ids: [task.id] }, { onSuccess: () => toast({ tone: "neutral", title: t("removed") }) }),
            },
          });
          onClose();
        },
        onError: (error) => {
          if (!saveError(error, input)) {
            toast({ tone: "danger", title: tCreate("failed") });
            return;
          }
          // Partially saved: the task exists, so the sheet closes like on success.
          if (error instanceof RepositoryError && error.code === "partial") onClose();
        },
      },
    );
  };

  /** A tile switches the view in place: the module's own form opens with the text typed so far. */
  const choose = (next: QuickAddType) => {
    setType(next);
    if (next === "event") return setEventForm(true);
    const sheet = TYPES.find((option) => option.id === next)?.sheet;
    if (!sheet) return;
    const search = new URLSearchParams(window.location.search);
    stagePrivateDraft(`sheet:${sheet}`, { text: value.trim(), title: value.trim() });
    search.delete(QUICK_ADD_TEXT_PARAM);
    router.replace(sheetHref(pathname, search.toString(), sheet), { scroll: false });
  };

  const save = () => {
    if (current.id === "task") return saveTask();
    if (current.id === "event" && personalGap) { setEventForm(true); return; }
    if (current.id === "inbox") { capture.mutate({text:value,source:"quick-add"},{onSuccess:onClose,onError:()=>toast({tone:"danger",title:tCreate("failed")})}); return; }
    if (current.sheet) {
      // Private text stays in memory while the sheet identity changes.
      const search = new URLSearchParams(window.location.search);
      stagePrivateDraft(`sheet:${current.sheet}`,{text:value.trim()});
      search.delete(QUICK_ADD_TEXT_PARAM);
      router.replace(sheetHref(pathname, search.toString(), current.sheet), { scroll: false });
      return;
    }
    consumeOpenedSheet();
    // Event without the live calendar gap (offline): open the calendar's own new-event dialog, not just the page.
    router.replace(current.id === "event" ? `${personalModuleHref("calendar")}?calendarEvent=new` : personalModuleHref("inbox"));
  };

  if(eventForm)return <NewCalendarEventForm initialTitle={value} onClose={onClose}/>;
  return (
    <div data-quick-add="" className="flex flex-col gap-4">
      <div className="flex min-h-14 items-center gap-3 rounded-field bg-subtle px-4 focus-within:focus-ring">
        <Plus aria-hidden="true" size={18} className="shrink-0 text-fg-muted" />
        <input
          id={inputId}
          // The sheet opens to type: focus lands here, not on the close button.
          autoFocus
          value={value}
          dir="auto"
          aria-label={t("inputLabel")}
          aria-describedby={error ? `${hintId} ${errorId}` : hintId}
          aria-invalid={error || undefined}
          placeholder={t("placeholder")}
          onChange={(event) => {
            setValue(event.target.value);
            setError(false);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (event.metaKey || event.ctrlKey) details();
            else save();
          }}
          className="min-w-0 flex-1 bg-transparent text-body font-semibold text-fg outline-none placeholder:font-normal placeholder:text-fg-muted"
        />
      </div>
      {error && (
        <p id={errorId} role="alert" className="-mt-2 text-sm text-danger-text">
          {t("titleRequired")}
        </p>
      )}

      {current.id === "task"?<TaskAvailabilityNotice/>:null}
      {current.id === "task" && (
        <ParsedChips parsed={parsed} today={today} fallback={value.trim() ? t("todayUnscheduled") : undefined} />
      )}
      {personalGap&&current.id==="task"?<div className="flex flex-col gap-2"><Button variant="secondary" disabled={serverParse.isPending||!value.trim()} onClick={()=>serverParse.mutate()}>{tr("parseCapture")}</Button>{serverParse.data?.rawText===value?<><p className="text-sm" dir="auto">{serverParse.data.title}</p><Button variant="secondary" onClick={()=>{if(serverParse.data!.timezone===getPlannerTimeZone())setAcceptedParse(serverParse.data!);}}>{tr("useParsedFields")}</Button></>:null}{serverParse.error?<RuntimeError error={serverParse.error}/>:null}</div>:null}

      <PillGroup
        label={t("typeLabel")}
        value={current.id}
        onValueChange={choose}
        options={types.map(({ id }) => ({ value: id, label: t(`types.${id}`),disabled:id==="task"&&!config.tasksEnabled }))}
      />
      {current.id !== "task" && current.id !== "inbox" && <p className="text-sm text-fg-secondary">{t(`later.${current.id}`)}</p>}

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
        <p id={hintId} className="me-auto flex items-center gap-1.5 text-xs text-fg-muted max-lg:hidden">
          <Kbd>↵</Kbd> {t("hint")}
        </p>
        {current.id === "task" && (
          <Button disabled={!config.tasksEnabled} variant="outline" onClick={details}>
            {t("details")}
          </Button>
        )}
        <Button disabled={current.id==="task"&&!config.tasksEnabled} onClick={save} loading={create.isPending||capture.isPending}>
          {current.id === "task" ? t("save") : t(`open.${current.id}`)}
        </Button>
      </div>
    </div>
  );
}
