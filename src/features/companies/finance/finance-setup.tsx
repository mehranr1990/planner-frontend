"use client";

import { Archive, ArchiveRestore, Link2, Pencil, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { AccessLoading } from "@/components/feedback/access-state";
import { EmptyState, ErrorState } from "@/components/feedback/state-views";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button, IconButton } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import type { FinanceCategory } from "@/data/company-domain";
import { useCompanyMutation, useCompanyProjects, useExpenseCategories, useProjectReferences } from "@/data/company-queries";
import { useCompany, useCompanyWritable } from "../company-gate";
import { financeErrorKey } from "./finance-errors";
import { FinanceScopePicker, useFinanceScope } from "./finance-scope";

/*
 * Settings › Finance (CO-1): the expense categories and project references of one finance context. A new Company
 * starts with none, so a member cannot file an expense until a manager has added a category here — all in the
 * Client, no raw API call. The server checks who may write; its refusal is shown as is.
 */

export function FinanceSetup() {
  const scope = useFinanceScope();
  const t = useTranslations("CompanyFinance.setup");
  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-fg-secondary">{t("intro")}</p>
      <FinanceScopePicker scope={scope} />
      {scope.options.length === 0 ? (
        <InlineAlert tone="info" title={t("noScope")} />
      ) : (
        <>
          <Categories departmentId={scope.departmentId} />
          <ProjectReferences departmentId={scope.departmentId} />
        </>
      )}
    </div>
  );
}

function Categories({ departmentId }: { departmentId: string | null }) {
  const t = useTranslations("CompanyFinance.setup.categories");
  const tError = useTranslations("CompanyFinance.errors");
  const { company } = useCompany();
  const writable = useCompanyWritable();
  const categories = useExpenseCategories(company.id, departmentId);
  const [title, setTitle] = useState("");
  const [touched, setTouched] = useState(false);
  const [renaming, setRenaming] = useState<FinanceCategory | null>(null);
  const create = useCompanyMutation(company.id, (repo, id, name: string) => repo.createExpenseCategory(id, departmentId, name));
  const update = useCompanyMutation(company.id, (repo, id, vars: { category: FinanceCategory; patch: { title?: string; archived?: boolean } }) =>
    repo.updateExpenseCategory(id, departmentId, vars.category.id, vars.patch),
  );
  const failure = create.error ?? update.error;
  return (
    <section aria-labelledby="finance-categories" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 id="finance-categories" className="type-title text-fg">
          {t("title")}
        </h3>
        <p className="text-xs text-fg-secondary">{t("hint")}</p>
      </div>
      {writable ? (
        <form
          method="post"
          className="flex flex-wrap items-start gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (!title.trim()) return;
            create.mutate(title, {
              onSuccess: () => {
                setTitle("");
                setTouched(false);
                toast({ title: t("created") });
              },
            });
          }}
        >
          <Field invalid={touched && !title.trim()} className="min-w-56 flex-1">
            <FieldLabel className="sr-only">{t("name")}</FieldLabel>
            <Input dir="auto" value={title} maxLength={300} placeholder={t("name")} onChange={(event) => setTitle(event.target.value)} />
            {touched && !title.trim() ? <FieldError>{t("nameRequired")}</FieldError> : null}
          </Field>
          <Button type="submit" className="gap-2" disabled={create.isPending}>
            <Icon icon={Plus} size={16} />
            {t("add")}
          </Button>
        </form>
      ) : null}
      {failure ? <InlineAlert tone="danger" title={t("failed")} description={tError(financeErrorKey(failure))} /> : null}
      {categories.isError ? (
        <ErrorState onRetry={() => void categories.refetch()} />
      ) : !categories.data ? (
        <AccessLoading />
      ) : categories.data.length === 0 ? (
        <EmptyState title={t("empty.title")} description={t("empty.body")} size="compact" />
      ) : (
        <ul className="flex flex-col gap-2">
          {categories.data.map((category) => (
            <li key={category.id} className="flex flex-wrap items-center gap-3 rounded-row bg-subtle px-3 py-2.5">
              <bdi className="min-w-0 flex-1 truncate text-sm font-bold text-fg">{category.title}</bdi>
              {category.archived ? <span className="rounded-pill bg-surface px-2.5 py-1 text-xs font-bold text-fg-secondary">{t("archivedBadge")}</span> : null}
              {writable ? (
                <>
                  <IconButton icon={Pencil} size="sm" variant="ghost" label={t("rename", { name: category.title })} onClick={() => setRenaming(category)} />
                  <IconButton
                    icon={category.archived ? ArchiveRestore : Archive}
                    size="sm"
                    variant="ghost"
                    label={category.archived ? t("restore", { name: category.title }) : t("archive", { name: category.title })}
                    disabled={update.isPending}
                    onClick={() => update.mutate({ category, patch: { archived: !category.archived } }, { onSuccess: () => toast({ title: category.archived ? t("restored") : t("archived") }) })}
                  />
                </>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {renaming ? (
        <RenameDialog
          category={renaming}
          pending={update.isPending}
          onClose={() => setRenaming(null)}
          onSave={(next) =>
            update.mutate(
              { category: renaming, patch: { title: next } },
              {
                onSuccess: () => {
                  setRenaming(null);
                  toast({ title: t("renamed") });
                },
              },
            )
          }
        />
      ) : null}
    </section>
  );
}

function RenameDialog({ category, pending, onClose, onSave }: { category: FinanceCategory; pending: boolean; onClose: () => void; onSave: (title: string) => void }) {
  const t = useTranslations("CompanyFinance.setup.categories");
  const [title, setTitle] = useState(category.title);
  const [touched, setTouched] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("renameTitle")}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (title.trim() && title.trim() !== category.title) onSave(title.trim());
            else if (title.trim()) onClose();
          }}
        >
          <Field invalid={touched && !title.trim()}>
            <FieldLabel>{t("name")}</FieldLabel>
            <Input dir="auto" value={title} maxLength={300} onChange={(event) => setTitle(event.target.value)} />
            {touched && !title.trim() ? <FieldError>{t("nameRequired")}</FieldError> : null}
          </Field>
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={pending}>
              {t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ProjectReferences({ departmentId }: { departmentId: string | null }) {
  const t = useTranslations("CompanyFinance.setup.references");
  const tError = useTranslations("CompanyFinance.errors");
  const { company } = useCompany();
  const writable = useCompanyWritable();
  const references = useProjectReferences(company.id, departmentId);
  const projects = useCompanyProjects(company.id, company.role);
  const [projectId, setProjectId] = useState("");
  const add = useCompanyMutation(company.id, (repo, id, project: string) => repo.addProjectReference(id, departmentId, project));
  const linked = new Set((references.data ?? []).map((reference) => reference.projectId));
  const choices = (projects.data ?? []).filter((project) => !linked.has(project.id));
  return (
    <section aria-labelledby="finance-references" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 id="finance-references" className="type-title text-fg">
          {t("title")}
        </h3>
        <p className="text-xs text-fg-secondary">{t("hint")}</p>
      </div>
      {writable ? (
        <div className="flex flex-wrap items-end gap-2">
          <Field className="min-w-56 flex-1">
            <FieldLabel>{t("project")}</FieldLabel>
            <Select value={projectId} onValueChange={setProjectId} placeholder={choices.length ? t("choose") : t("noneToLink")} disabled={choices.length === 0}>
              {choices.map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  {project.name}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <Button
            type="button"
            className="gap-2"
            disabled={!projectId || add.isPending}
            onClick={() =>
              add.mutate(projectId, {
                onSuccess: () => {
                  setProjectId("");
                  toast({ title: t("linked") });
                },
              })
            }
          >
            <Icon icon={Link2} size={16} />
            {t("link")}
          </Button>
        </div>
      ) : null}
      {add.isError ? <InlineAlert tone="danger" title={t("failed")} description={tError(financeErrorKey(add.error))} /> : null}
      {references.isError ? (
        <ErrorState onRetry={() => void references.refetch()} />
      ) : !references.data ? (
        <AccessLoading />
      ) : references.data.length === 0 ? (
        <EmptyState title={t("empty.title")} description={t("empty.body")} size="compact" />
      ) : (
        <ul className="flex flex-col gap-2">
          {references.data.map((reference) => (
            <li key={reference.id} className="flex items-center gap-3 rounded-row bg-subtle px-3 py-2.5">
              <Icon icon={Link2} size={15} className="text-fg-secondary" />
              <bdi className="min-w-0 flex-1 truncate text-sm font-bold text-fg">{reference.projectName || t("unnamed")}</bdi>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
