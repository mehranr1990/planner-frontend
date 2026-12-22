"use client";

import { Archive, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { useCompanyMutation, useDepartments } from "@/data/company-queries";
import {
  useArchiveResourceWorkflow,
  useCreateResourceWorkflow,
  usePublishResourceWorkflow,
  useRenameResourceType,
  useResourceTypeRows,
  useResourceWorkflows,
  useSaveResourceWorkflow,
} from "@/data/company-resource-queries";
import type { ResourceRoleName, ResourceTypeRow, ResourceWorkflowRow, WorkflowStep } from "@/data/company-resource-repo";
import { StatusChip } from "@/design-system/feedback/status-chip";
import { useCompany } from "../company-gate";
import { useResourceError, useWhen } from "./resource-support";

/*
 * P06-C · Resource types (list, create, rename) and the approval path of each type: up to ten ordered steps, each with
 * the roles allowed to approve it. A request is accepted only while the type has a PUBLISHED path; publishing replaces
 * the previously published one (requests already sent keep the path they were sent with).
 */

const ROLES: readonly ResourceRoleName[] = ["OWNER", "ORG_ADMIN", "DEPT_MANAGER"];
const MAX_STEPS = 10;

/** The contexts the caller may configure: the root for Owner / Org Admin, every department for them, else their own. */
export function useManageableContexts(): { id: string | null; name: string }[] {
  const { company, capabilities } = useCompany();
  const departments = useDepartments(company.id);
  const all = capabilities.allDepartments;
  return [
    ...(all ? [{ id: null, name: company.name }] : []),
    ...(departments.data ?? []).filter((department) => all || capabilities.managedDepartmentIds.includes(department.id)).map((department) => ({ id: department.id as string | null, name: department.name })),
  ];
}

export function ResourceTypesDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations("CompanyResourceFlow.types");
  const { company } = useCompany();
  const contexts = useManageableContexts();
  const [picked, setPicked] = useState<string>("");
  const context = contexts.find((entry) => (entry.id ?? "root") === picked) ?? contexts[0];
  const types = useResourceTypeRows(company.id);
  const fail = useResourceError();
  const [title, setTitle] = useState("");
  const create = useCompanyMutation(company.id, (repo, id, vars: { departmentId: string | null; title: string }) => repo.createResourceType(id, vars.departmentId, vars.title));
  const rows = (types.data ?? []).filter((row) => context && row.departmentId === context.id);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("title")} description={t("description")} size="lg">
        {!context ? (
          <InlineAlert tone="info" title={t("noContext")} />
        ) : (
          <div className="flex flex-col gap-4">
            {contexts.length > 1 ? (
              <Field>
                <FieldLabel>{t("context")}</FieldLabel>
                <Select value={picked || (context.id ?? "root")} onValueChange={setPicked}>
                  {contexts.map((entry) => (
                    <SelectItem key={entry.id ?? "root"} value={entry.id ?? "root"}>
                      {entry.name}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
            ) : null}
            <form
              method="post"
              className="flex items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (!title.trim()) return;
                create.mutate({ departmentId: context.id, title: title.trim() }, { onSuccess: () => { setTitle(""); toast({ title: t("created") }); } });
              }}
            >
              <Field className="min-w-0 flex-1">
                <FieldLabel>{t("newType")}</FieldLabel>
                <Input dir="auto" maxLength={300} value={title} onChange={(event) => setTitle(event.target.value)} />
              </Field>
              <Button type="submit" className="gap-1.5" loading={create.isPending} disabled={!title.trim()}>
                <Icon icon={Plus} size={14} />
                {t("add")}
              </Button>
            </form>
            {create.isError ? <InlineAlert tone="danger" title={fail(create.error)} /> : null}
            {types.isError ? <InlineAlert tone="danger" title={t("loadFailed")} /> : null}
            {types.isSuccess && rows.length === 0 ? <p className="text-sm text-fg-secondary">{t("empty")}</p> : null}
            <ul className="flex flex-col gap-3">
              {rows.map((row) => (
                <TypeRow key={row.id} row={row} />
              ))}
            </ul>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function TypeRow({ row }: { row: ResourceTypeRow }) {
  const t = useTranslations("CompanyResourceFlow.types");
  const { company } = useCompany();
  const fail = useResourceError();
  const rename = useRenameResourceType(company.id);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(row.title);
  const [open, setOpen] = useState(false);
  return (
    <li className="flex flex-col gap-2 rounded-row px-3 py-2.5 inset-ring inset-ring-line">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {editing ? (
          <form
            method="post"
            className="flex min-w-0 flex-1 items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!name.trim()) return;
              rename.mutate({ departmentId: row.departmentId, typeId: row.id, title: name.trim() }, { onSuccess: () => { setEditing(false); toast({ title: t("renamed") }); } });
            }}
          >
            <Input dir="auto" aria-label={t("renameLabel")} maxLength={300} className="min-w-0 flex-1" value={name} onChange={(event) => setName(event.target.value)} />
            <Button type="submit" size="sm" loading={rename.isPending} disabled={!name.trim()}>
              {t("save")}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => { setEditing(false); setName(row.title); rename.reset(); }}>
              {t("cancel")}
            </Button>
          </form>
        ) : (
          <>
            <bdi className="min-w-0 truncate text-sm font-bold text-fg">{row.title}</bdi>
            <span className="flex gap-1.5">
              <Button size="sm" variant="ghost" onClick={() => setEditing(true)} aria-label={t("renameType", { name: row.title })}>
                {t("rename")}
              </Button>
              <Button size="sm" variant="secondary" aria-expanded={open} onClick={() => setOpen((value) => !value)} aria-label={t("approvalPathFor", { name: row.title })}>
                {t("approvalPath")}
              </Button>
            </span>
          </>
        )}
      </div>
      {rename.isError ? <InlineAlert tone="danger" title={fail(rename.error)} /> : null}
      {open ? <WorkflowEditor type={row} /> : null}
    </li>
  );
}

const STATE_TONE = { draft: "warning", published: "success", archived: "neutral" } as const;

function WorkflowEditor({ type }: { type: ResourceTypeRow }) {
  const t = useTranslations("CompanyResourceFlow.workflow");
  const { company } = useCompany();
  const when = useWhen();
  const versions = useResourceWorkflows(company.id, type.departmentId, type.id);
  const archive = useArchiveResourceWorkflow(company.id);
  const fail = useResourceError();
  if (versions.isError) return <InlineAlert tone="danger" title={t("loadFailed")} />;
  if (!versions.data) return <p className="text-xs text-fg-muted">{t("loading")}</p>;
  const draft = versions.data.find((version) => version.state === "draft");
  const published = versions.data.find((version) => version.state === "published");
  return (
    <div className="flex flex-col gap-3 rounded-row bg-subtle px-3 py-3">
      <p className="text-xs text-fg-secondary">{t("rule")}</p>
      {published ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <StatusChip tone={STATE_TONE.published}>{t("state.published")}</StatusChip>
            <span className="text-xs text-fg-muted">{published.publishedAt ? t("publishedAt", { when: when(published.publishedAt) }) : null}</span>
          </div>
          <StepsView steps={published.steps} />
          <ConfirmDialog
            title={t("archiveTitle")}
            description={t("archiveBody")}
            confirmLabel={t("archive")}
            tone="destructive"
            error={archive.isError ? fail(archive.error) : undefined}
            onConfirm={() => archive.mutateAsync({ departmentId: type.departmentId, versionId: published.id }).then(() => toast({ title: t("archived") }))}
            trigger={
              <Button size="sm" variant="secondary" className="gap-1.5 self-start" disabled={archive.isPending}>
                <Icon icon={Archive} size={14} />
                {t("archive")}
              </Button>
            }
          />
        </div>
      ) : (
        <InlineAlert tone="warning" title={t("noneTitle")} description={t("noneBody")} />
      )}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <StatusChip tone={STATE_TONE.draft}>{t("state.draft")}</StatusChip>
        </div>
        <DraftEditor key={draft?.id ?? `new-${published?.id ?? "none"}`} type={type} draft={draft} basis={published} />
      </div>
    </div>
  );
}

function StepsView({ steps }: { steps: WorkflowStep[] }) {
  const t = useTranslations("CompanyResourceFlow.workflow");
  const tRole = useTranslations("CompanyResourceFlow.role");
  return (
    <ol className="flex flex-col gap-1 text-sm">
      {steps.map((step, index) => (
        <li key={index} className="flex flex-wrap gap-x-2">
          <span className="font-bold text-fg">{t("step", { n: index + 1 })}</span>
          <span className="text-fg-secondary">{step.roles.map((role) => tRole(role)).join(" / ")}</span>
        </li>
      ))}
    </ol>
  );
}

const sameSteps = (a: WorkflowStep[], b: WorkflowStep[]) => JSON.stringify(a) === JSON.stringify(b);

/** Edits the draft (or starts one, from the published steps as a basis): saved explicitly, published only when saved. */
function DraftEditor({ type, draft, basis }: { type: ResourceTypeRow; draft: ResourceWorkflowRow | undefined; basis: ResourceWorkflowRow | undefined }) {
  const t = useTranslations("CompanyResourceFlow.workflow");
  const tRole = useTranslations("CompanyResourceFlow.role");
  const { company } = useCompany();
  const fail = useResourceError();
  const create = useCreateResourceWorkflow(company.id);
  const save = useSaveResourceWorkflow(company.id);
  const publish = usePublishResourceWorkflow(company.id);
  const initial: WorkflowStep[] = draft?.steps ?? basis?.steps ?? [{ roles: ["OWNER"] }];
  const [steps, setSteps] = useState<WorkflowStep[]>(initial.map((step) => ({ roles: [...step.roles] })));
  const [actionId, setActionId] = useState(() => crypto.randomUUID());
  const dirty = !draft || !sameSteps(steps, draft.steps);
  const valid = steps.length >= 1 && steps.length <= MAX_STEPS && steps.every((step) => step.roles.length >= 1);
  const toggle = (index: number, role: ResourceRoleName, on: boolean) =>
    setSteps((current) => current.map((step, i) => (i === index ? { roles: ROLES.filter((candidate) => (candidate === role ? on : step.roles.includes(candidate))) } : step)));
  const submit = () => {
    if (!valid) return;
    if (draft) save.mutate({ departmentId: type.departmentId, versionId: draft.id, steps }, { onSuccess: () => toast({ title: t("saved") }) });
    else
      create.mutate(
        { departmentId: type.departmentId, actionId, typeId: type.id, steps },
        { onSuccess: () => toast({ title: t("saved") }), onError: () => setActionId(crypto.randomUUID()) },
      );
  };
  const error = save.error ?? create.error;
  return (
    <div className="flex flex-col gap-2">
      <ol className="flex flex-col gap-2">
        {steps.map((step, index) => (
          <li key={index} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-row bg-surface px-3 py-2">
            <span className="text-sm font-bold text-fg">{t("step", { n: index + 1 })}</span>
            <span className="flex flex-wrap gap-x-3 gap-y-1">
              {ROLES.map((role) => (
                <Checkbox key={role} label={tRole(role)} checked={step.roles.includes(role)} onCheckedChange={(on) => toggle(index, role, on === true)} />
              ))}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="ms-auto gap-1"
              disabled={steps.length <= 1}
              aria-label={t("removeStep", { n: index + 1 })}
              onClick={() => setSteps((current) => current.filter((_, i) => i !== index))}
            >
              <Icon icon={Trash2} size={14} />
            </Button>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="secondary" className="gap-1.5" disabled={steps.length >= MAX_STEPS} onClick={() => setSteps((current) => [...current, { roles: ["ORG_ADMIN"] }])}>
          <Icon icon={Plus} size={14} />
          {t("addStep")}
        </Button>
        <Button type="button" size="sm" loading={save.isPending || create.isPending} disabled={!valid || !dirty} onClick={submit}>
          {t("saveDraft")}
        </Button>
        {draft ? (
          <ConfirmDialog
            title={t("publishTitle")}
            description={basis ? t("publishReplaces") : t("publishBody")}
            confirmLabel={t("publish")}
            error={publish.isError ? fail(publish.error) : undefined}
            onConfirm={() => publish.mutateAsync({ departmentId: type.departmentId, versionId: draft.id }).then(() => toast({ title: t("published") }))}
            trigger={
              <Button type="button" size="sm" disabled={dirty || publish.isPending}>
                {t("publish")}
              </Button>
            }
          />
        ) : null}
      </div>
      {!valid ? <p className="text-xs font-semibold text-danger-text">{t("rolesRequired")}</p> : null}
      {draft && dirty ? <p className="text-xs text-fg-muted">{t("saveFirst")}</p> : null}
      {error ? <InlineAlert tone="danger" title={fail(error)} /> : null}
    </div>
  );
}
