"use client";

import { useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import type { CompanyGoal } from "@/data/company-domain";
import { useCompanyMutation } from "@/data/company-queries";
import { useCompanyRepository } from "@/data/company-provider";
import { parseLocalizedNumber } from "@/lib/locale/digits";
import { useCompany, useCompanyWritable } from "../company-gate";
import { useCompanyFormat } from "../format";

/*
 * FND-6 · Company goal management: complete / abandon, add a key result, archive one, and each key
 * result's check-in history (server rows). Progress is the server's; a goal's owner / context managers
 * are the server's rule, so a refusal is reported rather than hidden.
 */
export function CompanyGoalManage({ goal }: { goal: CompanyGoal }) {
  const t = useTranslations("Company.goals.manage");
  const { company } = useCompany();
  const writable = useCompanyWritable();
  const repo = useCompanyRepository();
  const format = useCompanyFormat(company.currency);
  const status = useCompanyMutation(company.id, (r, id, next: "ACTIVE" | "COMPLETED" | "ABANDONED") => r.setGoalStatus!(id, goal.id, next));
  const archive = useCompanyMutation(company.id, (r, id, krId: string) => r.archiveKeyResult!(id, goal.id, krId));
  const [adding, setAdding] = useState(false);
  const [history, setHistory] = useState<{ id: string; rows: readonly { id: string; value: string; note: string | null; at: string }[] } | null>(null);
  if (!writable || !repo.setGoalStatus) return null;
  const fail = () => toast({ title: t("failed"), tone: "danger" });
  return (
    <section aria-label={t("title")} className="flex flex-col gap-2 border-t border-line pt-3">
      <h3 className="text-xs font-bold tracking-wide text-fg-secondary uppercase">{t("title")}</h3>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" disabled={status.isPending} onClick={() => status.mutate("COMPLETED", { onSuccess: () => toast({ title: t("completed") }), onError: fail })}>
          {t("complete")}
        </Button>
        <ConfirmDialog
          tone="destructive"
          title={t("abandonTitle")}
          description={t("abandonBody")}
          confirmLabel={t("abandon")}
          onConfirm={() => status.mutateAsync("ABANDONED").then(() => toast({ title: t("abandoned") }), (error: unknown) => { fail(); throw error; })}
          trigger={
            <Button size="sm" variant="ghost" className="text-danger-text">
              {t("abandon")}
            </Button>
          }
        />
        <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>
          {t("addKr")}
        </Button>
      </div>
      <ul className="flex flex-col gap-1">
        {goal.keyResults.map((kr) => (
          <li key={kr.id} className="flex flex-col gap-1 rounded-row bg-subtle px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <bdi className="min-w-0 flex-1 truncate text-sm font-semibold text-fg">{kr.title}</bdi>
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={history?.id === kr.id}
                onClick={() => (history?.id === kr.id ? setHistory(null) : void repo.keyResultHistory!(company.id, goal.id, kr.id).then((rows) => setHistory({ id: kr.id, rows }), fail))}
              >
                {t("history")}
              </Button>
              <Button size="sm" variant="ghost" disabled={archive.isPending} onClick={() => archive.mutate(kr.id, { onSuccess: () => toast({ title: t("krArchived") }), onError: fail })}>
                {t("archiveKr")}
              </Button>
            </div>
            {history?.id === kr.id ? (
              history.rows.length === 0 ? (
                <p className="text-xs text-fg-secondary">{t("noHistory")}</p>
              ) : (
                <ul className="text-xs text-fg-secondary" aria-label={t("history")}>
                  {history.rows.map((row) => (
                    <li key={row.id}>
                      <bdi dir="ltr">{row.value}</bdi> · {format.relative(row.at)}
                      {row.note ? ` · ${row.note}` : ""}
                    </li>
                  ))}
                </ul>
              )
            ) : null}
          </li>
        ))}
      </ul>
      {adding ? <AddKr goalId={goal.id} onClose={() => setAdding(false)} /> : null}
    </section>
  );
}

function AddKr({ goalId, onClose }: { goalId: string; onClose: () => void }) {
  const t = useTranslations("Company.goals.manage");
  const { company } = useCompany();
  const add = useCompanyMutation(company.id, (r, id, input: { title: string; start: number; target: number; unit: string }) => r.addKeyResult!(id, goalId, input));
  const [title, setTitle] = useState("");
  const [start, setStart] = useState("0");
  const [target, setTarget] = useState("100");
  const [unit, setUnit] = useState("");
  const [failed, setFailed] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setFailed(false);
    const s = parseLocalizedNumber(start);
    const g = parseLocalizedNumber(target);
    if (s === null || g === null) return setFailed(true);
    add.mutate({ title, start: s, target: g, unit }, { onSuccess: () => { toast({ title: t("krAdded") }); onClose(); }, onError: () => setFailed(true) });
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent title={t("addKr")} size="sm">
        <form method="post" onSubmit={submit} className="flex flex-col gap-3">
          <Field>
            <FieldLabel>{t("krTitle")}</FieldLabel>
            <Input value={title} maxLength={300} autoFocus onChange={(event) => setTitle(event.target.value)} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field>
              <FieldLabel>{t("krStart")}</FieldLabel>
              <Input dir="ltr" inputMode="decimal" value={start} onChange={(event) => setStart(event.target.value)} />
            </Field>
            <Field>
              <FieldLabel>{t("krTarget")}</FieldLabel>
              <Input dir="ltr" inputMode="decimal" value={target} onChange={(event) => setTarget(event.target.value)} />
            </Field>
          </div>
          <Field>
            <FieldLabel>{t("krUnit")}</FieldLabel>
            <Input value={unit} maxLength={30} onChange={(event) => setUnit(event.target.value)} />
          </Field>
          {failed ? <InlineAlert tone="danger" title={t("krFailed")} /> : null}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={!title.trim() || add.isPending}>
              {t("addKr")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
