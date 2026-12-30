"use client";

import { useTranslations } from "next-intl";
import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { Task } from "@/data/domain";
import type { TaskPatch } from "@/data/repositories";
import { DayField } from "@/features/goals/goal-sheet";

/*
 * The date of a repeating task's series task. It is not a day-plan item (lists and Reschedule leave it out) and
 * no occurrence copies its dates, so it is changed as a plain field, without time-slot suggestions or blocks.
 */
export function SeriesDateDialog({ task, onSave, onClose }: { task: Task; onSave(patch: TaskPatch): void; onClose(): void }) {
  const t = useTranslations("Tasks.detail.seriesDate");
  const timeId = useId();
  const [day, setDay] = useState(task.date);
  const [time, setTime] = useState(task.time ?? "");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSave({ date: day, time: day ? time || null : null });
    onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent title={t("title")} description={t("hint")} size="sm">
        <form method="post" onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <DayField label={t("day")} emptyLabel={t("noDay")} clearLabel={t("clear")} value={day} onChange={setDay} />
          <div className="flex flex-col gap-1.5">
            <label htmlFor={timeId} className="text-sm font-bold text-fg">
              {t("time")}
            </label>
            <Input id={timeId} type="time" dir="ltr" className="w-32" value={time} disabled={!day} onChange={(event) => setTime(event.target.value)} />
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit">{t("save")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
