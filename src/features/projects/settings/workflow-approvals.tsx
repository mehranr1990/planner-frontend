"use client";

import { ShieldCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import type { ProjectPerson } from "@/data/project-domain";

/*
 * PRJ-2 · approval-gated transitions in the Workflow editor. Each allowed transition can name the members who
 * must approve it (up to 20); a transition with approvers makes the server ask for an approval before a task
 * moves along it, one without moves at once. The gate is saved in the draft with the rest of the workflow and
 * takes effect only for tasks on the version that is published afterwards: tasks already on an earlier version
 * keep their own transitions (nothing is migrated). Read-only without workflow.publish.
 */

export interface TransitionGate {
  key: string;
  from: string;
  to: string;
  approvers: readonly string[];
}

export function WorkflowApprovals({
  gates,
  members,
  editable,
  onChange,
}: {
  gates: readonly TransitionGate[];
  members: readonly ProjectPerson[];
  editable: boolean;
  onChange: (key: string, approvers: readonly string[]) => void;
}) {
  const t = useTranslations("ProjectSettings.workflow.approvals");
  const [editing, setEditing] = useState<TransitionGate | null>(null);
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const nameOf = (id: string) => members.find((member) => member.id === id)?.name ?? t("someone");
  if (gates.length === 0) return null;
  return (
    <section aria-labelledby="wf-approvals" className="flex flex-col gap-2">
      <h3 id="wf-approvals" className="text-xs font-bold tracking-[0.08em] text-fg-secondary uppercase">
        {t("title")}
      </h3>
      <p className="text-xs font-medium text-fg-secondary">{t("intro")}</p>
      <ul className="flex flex-col gap-1.5">
        {gates.map((gate) => (
          <li key={gate.key} className="flex flex-wrap items-center justify-between gap-2 rounded-[18px] bg-subtle px-3 py-2">
            <span className="min-w-0 text-sm text-fg">
              <bdi className="font-semibold">
                {gate.from} → {gate.to}
              </bdi>
              <span className="block text-xs text-fg-secondary">
                {gate.approvers.length === 0 ? t("none") : t("approvers", { names: gate.approvers.map(nameOf).join(", ") })}
              </span>
            </span>
            {editable ? (
              <Button type="button" size="sm" variant="secondary" className="gap-2" onClick={() => (setChosen(gate.approvers), setEditing(gate))}>
                <Icon icon={ShieldCheck} size={14} />
                {gate.approvers.length === 0 ? t("require") : t("change")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {editing ? (
        <Dialog open onOpenChange={(open) => (open ? undefined : setEditing(null))}>
          <DialogContent title={t("dialog", { from: editing.from, to: editing.to })} size="md" data-scope="project">
            <p className="text-sm text-fg-secondary">{t("dialogBody")}</p>
            <fieldset className="flex max-h-72 flex-col gap-1 overflow-y-auto">
              <legend className="sr-only">{t("who")}</legend>
              {members.map((member) => (
                <Checkbox
                  key={member.id}
                  checked={chosen.includes(member.id)}
                  disabled={!chosen.includes(member.id) && chosen.length >= 20}
                  label={<bdi>{member.name}</bdi>}
                  wrapperClassName="min-h-10"
                  onCheckedChange={(checked) => setChosen((current) => (checked === true ? [...current, member.id] : current.filter((id) => id !== member.id)))}
                />
              ))}
            </fieldset>
            <div className="sticky bottom-0 flex flex-wrap justify-end gap-2 bg-surface pt-2">
              <Button type="button" variant="secondary" onClick={() => setEditing(null)}>
                {t("cancel")}
              </Button>
              {editing.approvers.length > 0 ? (
                <Button type="button" variant="ghost" className="text-danger-text" onClick={() => (onChange(editing.key, []), setEditing(null))}>
                  {t("remove")}
                </Button>
              ) : null}
              <Button type="button" disabled={chosen.length === 0} onClick={() => (onChange(editing.key, chosen), setEditing(null))}>
                {t("save")}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  );
}
