"use client";

import { Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { useRegisterActions } from "@/data/project-work-queries";
import { projectHref } from "@/features/navigation/contexts";
import { useWorkError } from "./task-work-panels";

/*
 * PRJ-4 · the risk and issue register: create, delete (retire) and checklist add / remove. A write is saved
 * for real before it is reported; failures keep the form open with the reason. Linking a checklist item to a
 * task creates the task first and removes it again if the link is refused, so no orphan task is left behind
 * (see risk-detail-view).
 */

const SEVERITIES = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;

export function RiskCreateDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const t = useTranslations("ProjectWork.register");
  const tCommon = useTranslations("Common");
  const message = useWorkError();
  const router = useRouter();
  const actions = useRegisterActions(projectId);
  const [kind, setKind] = useState<"RISK" | "ISSUE">("RISK");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [severity, setSeverity] = useState<(typeof SEVERITIES)[number]>("MEDIUM");
  const [probability, setProbability] = useState("50");
  const [mitigation, setMitigation] = useState("");
  const [error, setError] = useState<string | null>(null);
  const chance = Number(probability);
  const invalid = !title.trim() || title.trim().length > 300 || (kind === "RISK" && (probability.trim() === "" || !Number.isInteger(chance) || chance < 0 || chance > 100));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (invalid || actions.create.isPending) return;
    setError(null);
    actions.create.mutate(
      { kind, title, description, severity, mitigation, probability: kind === "RISK" ? chance : null },
      {
        onSuccess: (id) => {
          toast({ title: kind === "RISK" ? t("riskCreated") : t("issueCreated") });
          onClose();
          router.push(`${projectHref(projectId, "risks")}/${encodeURIComponent(id)}`);
        },
        onError: (caught) => setError(message(caught)),
      },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => (open || actions.create.isPending ? undefined : onClose())}>
      <DialogContent title={t("newTitle")} size="md" data-scope="project">
        <form method="post" className="flex flex-col gap-4" onSubmit={submit} noValidate>
          <Field>
            <FieldLabel>{t("kind")}</FieldLabel>
            <Select value={kind} onValueChange={(value) => setKind(value as "RISK" | "ISSUE")}>
              <SelectItem value="RISK">{t("risk")}</SelectItem>
              <SelectItem value="ISSUE">{t("issue")}</SelectItem>
            </Select>
          </Field>
          <Field required>
            <FieldLabel>{t("name")}</FieldLabel>
            <Input dir="auto" value={title} maxLength={300} autoFocus onChange={(event) => setTitle(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel>{t("severity")}</FieldLabel>
            <Select value={severity} onValueChange={(value) => setSeverity(value as (typeof SEVERITIES)[number])}>
              {SEVERITIES.map((item) => (
                <SelectItem key={item} value={item}>
                  {t(`level.${item}`)}
                </SelectItem>
              ))}
            </Select>
          </Field>
          {kind === "RISK" ? (
            <Field>
              <FieldLabel>{t("probability")}</FieldLabel>
              <Input type="number" inputMode="numeric" min={0} max={100} dir="ltr" value={probability} onChange={(event) => setProbability(event.target.value)} />
            </Field>
          ) : null}
          <Field>
            <FieldLabel>{t("description")}</FieldLabel>
            <Textarea dir="auto" rows={3} value={description} onChange={(event) => setDescription(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel>{t("mitigation")}</FieldLabel>
            <Textarea dir="auto" rows={3} value={mitigation} onChange={(event) => setMitigation(event.target.value)} />
          </Field>
          {error ? <InlineAlert tone="danger" title={error} /> : null}
          <div className="sticky bottom-0 flex justify-end gap-2 bg-surface pt-2">
            <Button type="button" variant="secondary" onClick={onClose} disabled={actions.create.isPending}>
              {tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={invalid || actions.create.isPending}>
              {t("create")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RiskDeleteButton({ projectId, itemId, title }: { projectId: string; itemId: string; title: string }) {
  const t = useTranslations("ProjectWork.register");
  const message = useWorkError();
  const router = useRouter();
  const actions = useRegisterActions(projectId);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | undefined>();
  return (
    <>
      <Button type="button" size="sm" variant="ghost" className="gap-2 text-danger-text" onClick={() => (setError(undefined), setOpen(true))}>
        <Icon icon={Trash2} size={14} />
        {t("delete")}
      </Button>
      {open ? (
        <ConfirmDialog
          open
          tone="destructive"
          title={t("deleteTitle", { name: title })}
          description={t("deleteBody")}
          error={error}
          onOpenChange={(next) => (next ? undefined : setOpen(false))}
          onConfirm={async () => {
            setError(undefined);
            try {
              await actions.remove.mutateAsync(itemId);
              toast({ title: t("deleted") });
              router.push(projectHref(projectId, "risks"));
            } catch (caught) {
              setError(message(caught));
              throw caught;
            }
          }}
        />
      ) : null}
    </>
  );
}

/** Adds a checklist item to a register item; the existing list renders it with the other items. */
export function RiskChecklistAdd({ projectId, itemId }: { projectId: string; itemId: string }) {
  const t = useTranslations("ProjectWork.register");
  const message = useWorkError();
  const actions = useRegisterActions(projectId);
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const name = title.trim();
    if (!name || actions.addChecklist.isPending) return;
    setError(null);
    actions.addChecklist.mutate({ itemId, title: name }, { onSuccess: () => setTitle(""), onError: (caught) => setError(message(caught)) });
  };
  return (
    <form method="post" className="flex flex-col gap-2" onSubmit={submit}>
      <div className="flex items-center gap-2">
        <Input dir="auto" value={title} maxLength={300} placeholder={t("checklistPlaceholder")} aria-label={t("checklistPlaceholder")} onChange={(event) => setTitle(event.target.value)} />
        <Button type="submit" disabled={!title.trim() || actions.addChecklist.isPending}>
          {t("checklistAdd")}
        </Button>
      </div>
      {error ? <InlineAlert tone="danger" title={error} /> : null}
    </form>
  );
}

export function RiskChecklistRemove({ projectId, itemId, checklistId, text }: { projectId: string; itemId: string; checklistId: string; text: string }) {
  const t = useTranslations("ProjectWork.register");
  const message = useWorkError();
  const actions = useRegisterActions(projectId);
  return (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      aria-label={t("checklistRemove", { title: text })}
      disabled={actions.removeChecklist.isPending}
      onClick={() => actions.removeChecklist.mutate({ itemId, checklistId }, { onError: (caught) => toast({ title: message(caught), tone: "danger" }) })}
    >
      <Icon icon={Trash2} size={16} />
    </Button>
  );
}
