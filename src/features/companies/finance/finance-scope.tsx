"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { Select, SelectItem } from "@/components/ui/select";
import { Field, FieldLabel } from "@/components/ui/field";
import { useDepartments } from "@/data/company-queries";
import { useCompany } from "../company-gate";

/*
 * P06-A · Finance settings are per context: the company root (Owner / Org Admin) and each department or unit
 * (Owner / Org Admin, or that department's manager). The server decides every write; this only lists the contexts the
 * caller can reasonably open. `departmentId` null = the company root.
 */

export interface FinanceScopeOption {
  /** "root" or the department id. */
  key: string;
  departmentId: string | null;
  name: string;
}

export function useFinanceScope(): { options: FinanceScopeOption[]; departmentId: string | null; select: (key: string) => void; key: string } {
  const { company, capabilities } = useCompany();
  const departments = useDepartments(company.id);
  const [chosen, setChosen] = useState<string | null>(null);
  const t = useTranslations("CompanyFinance.scope");
  const options: FinanceScopeOption[] = [
    ...(capabilities.allDepartments ? [{ key: "root", departmentId: null, name: t("root", { name: company.name }) }] : []),
    ...(departments.data ?? [])
      .filter((department) => capabilities.allDepartments || capabilities.managedDepartmentIds.includes(department.id))
      .map((department) => ({ key: department.id, departmentId: department.id, name: department.name })),
  ];
  const key = options.find((option) => option.key === chosen)?.key ?? options[0]?.key ?? "root";
  const current = options.find((option) => option.key === key);
  return { options, departmentId: current?.departmentId ?? null, key, select: setChosen };
}

export function FinanceScopePicker({ scope }: { scope: ReturnType<typeof useFinanceScope> }) {
  const t = useTranslations("CompanyFinance.scope");
  if (scope.options.length <= 1) {
    return scope.options[0] ? (
      <p className="text-xs font-semibold text-fg-secondary">
        {t("label")}: <bdi className="text-fg">{scope.options[0].name}</bdi>
      </p>
    ) : null;
  }
  return (
    <Field className="max-w-sm">
      <FieldLabel>{t("label")}</FieldLabel>
      <Select value={scope.key} onValueChange={scope.select}>
        {scope.options.map((option) => (
          <SelectItem key={option.key} value={option.key}>
            {option.name}
          </SelectItem>
        ))}
      </Select>
    </Field>
  );
}
