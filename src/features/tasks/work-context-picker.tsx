"use client";
import { useTranslations } from "next-intl";
import type { TaskContext } from "@/data/domain";
import { PillGroup } from "@/components/ui/pills";
import { useTasksFormat } from "./ui/use-tasks-format";
import type { EnergyLevel } from "@/data/domain";
export function WorkContextPicker({ value, onChange }: { value: TaskContext | null; onChange(value: TaskContext | null): void }) {
  const t = useTranslations("Personal.runtime");
  return <PillGroup label={t("workContext")} value={value ?? "none"} onValueChange={v => onChange(v === "none" ? null : v as TaskContext)} options={[{ value: "none", label: t("none") }, { value: "DEEP_WORK", label: t("DEEP_WORK") }, { value: "ADMIN_WORK", label: t("ADMIN_WORK") }]} />;
}
export function TaskEnergyPicker({ value, onChange, disabled }: { value: EnergyLevel | null; onChange(value: EnergyLevel | null): void; disabled?: boolean }) {
  const t = useTranslations("Personal.runtime");
  const labels = useTranslations("Tasks.create.fields");
  const format = useTasksFormat();
  return <PillGroup label={labels("energy")} value={value ?? "none"} onValueChange={v => onChange(v === "none" ? null : v as EnergyLevel)} options={[{ value: "none", label: t("none"), disabled }, ...(["low", "medium", "high"] as const).map(v => ({ value: v, label: format.energy(v), disabled }))]} />;
}
