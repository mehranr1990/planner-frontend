"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import type { CustomFieldType } from "@/data/project-domain";
import { useFieldList } from "@/data/project-queries";
import type { FieldSearchOperator } from "@/data/project-work-domain";
import { useFieldSearch } from "@/data/project-work-queries";
import { projectHref } from "@/features/navigation/contexts";
import { useWorkError } from "./task-work-panels";

/*
 * PRJ-3 · find tasks by a custom-field value (POST task-search). The server filters and pages; this list is
 * exactly its answer. A field type only offers the operators that make sense for it.
 */

const OPERATORS: Record<CustomFieldType, readonly FieldSearchOperator[]> = {
  text: ["EQ"],
  number: ["EQ", "GT", "GTE", "LT", "LTE"],
  date: ["EQ", "GT", "GTE", "LT", "LTE"],
  checkbox: ["EQ"],
  "single-select": ["EQ"],
  "multi-select": ["HAS"],
  person: [],
  url: [],
};

export function FieldSearchDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const t = useTranslations("ProjectWork.search");
  const message = useWorkError();
  const fields = useFieldList(projectId);
  const search = useFieldSearch(projectId);
  const searchable = (fields.data ?? []).filter((field) => OPERATORS[field.type].length > 0);
  const [fieldId, setFieldId] = useState("");
  const [operator, setOperator] = useState<FieldSearchOperator>("EQ");
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const field = searchable.find((item) => item.id === fieldId);
  const operators = field ? OPERATORS[field.type] : [];

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!field || search.isPending) return;
    setError(null);
    const input = field.type === "checkbox" ? value === "true" : value.trim();
    if (input === "") return;
    search.mutate({ fieldId: field.id, operator: operators.includes(operator) ? operator : operators[0]!, value: input }, { onError: (caught) => setError(message(caught)) });
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("title")} size="md" data-scope="project">
        <form method="post" className="flex flex-col gap-3" onSubmit={submit} noValidate>
          <Select value={fieldId || undefined} onValueChange={(next) => (setFieldId(next), setValue(""), search.reset())} aria-label={t("field")} placeholder={t("field")}>
            {searchable.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                <bdi>{item.name}</bdi>
              </SelectItem>
            ))}
          </Select>
          {searchable.length === 0 && fields.data ? <p className="text-sm text-fg-muted">{t("noFields")}</p> : null}
          {field ? (
            <div className="grid gap-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
              <Select value={operators.includes(operator) ? operator : operators[0]} onValueChange={(next) => setOperator(next as FieldSearchOperator)} aria-label={t("operator")} disabled={operators.length < 2}>
                {operators.map((item) => (
                  <SelectItem key={item} value={item}>
                    {t(`op.${item}`)}
                  </SelectItem>
                ))}
              </Select>
              {field.type === "checkbox" ? (
                <Select value={value || undefined} onValueChange={setValue} aria-label={t("value")} placeholder={t("value")}>
                  <SelectItem value="true">{t("yes")}</SelectItem>
                  <SelectItem value="false">{t("no")}</SelectItem>
                </Select>
              ) : field.type === "single-select" || field.type === "multi-select" ? (
                <Select value={value || undefined} onValueChange={setValue} aria-label={t("value")} placeholder={t("value")}>
                  {(field.options ?? []).map((option) => (
                    <SelectItem key={option} value={option}>
                      <bdi>{option}</bdi>
                    </SelectItem>
                  ))}
                </Select>
              ) : (
                <Input dir="auto" type={field.type === "date" ? "date" : "text"} inputMode={field.type === "number" ? "decimal" : undefined} value={value} aria-label={t("value")} onChange={(event) => setValue(event.target.value)} />
              )}
            </div>
          ) : null}
          <div className="sticky bottom-0 flex justify-end gap-2 bg-surface pt-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("close")}
            </Button>
            <Button type="submit" disabled={!field || !value.trim() || search.isPending}>
              {t("find")}
            </Button>
          </div>
        </form>
        {error ? <InlineAlert tone="danger" title={error} /> : null}
        {search.data ? (
          search.data.length === 0 ? (
            <p className="text-sm text-fg-muted">{t("none")}</p>
          ) : (
            <ul aria-label={t("results")} className="flex flex-col gap-1">
              {search.data.map((hit) => (
                <li key={hit.id}>
                  <Link href={`${projectHref(projectId, "tasks")}/${encodeURIComponent(hit.id)}`} className="flex min-h-11 items-center justify-between gap-2 rounded-row px-2 text-sm font-semibold text-fg hover:bg-subtle">
                    <bdi className="truncate">{hit.title}</bdi>
                    <span className="text-xs font-medium text-fg-secondary">{t(`status.${hit.status}`)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
