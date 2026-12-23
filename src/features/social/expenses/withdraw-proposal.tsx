"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { isLiveApi } from "@/api/runtime";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import type { SharedExpense } from "@/data/social-domain";
import { useSocialMutation } from "@/data/social-queries";
import { SocialError } from "@/data/social-repositories";
import { socialHref } from "../paths";
import { useLedgerErrorText } from "./use-ledger-error";

/**
 * Who may withdraw: the proposer of the revision that is still pending (the server checks the
 * same: a pending proposal, or a pending edit of an approved expense). Live only.
 */
export function canWithdrawProposal(e: SharedExpense): boolean {
  if (e.status === "proposed") return e.proposer.id === "me";
  if (e.status === "edit-pending") return e.pendingEdit?.by.id === "me";
  return false;
}

/** SOC-2: "Withdraw proposal" for the proposer while the proposal is pending. */
export function WithdrawProposal({ expense }: { expense: SharedExpense }) {
  const t = useTranslations("SocialFinanceFlow.withdraw");
  const errorText = useLedgerErrorText();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const withdraw = useSocialMutation((repo) => (repo.expenses.withdraw ? repo.expenses.withdraw(expense.id) : Promise.reject(new SocialError("unsupported"))));
  if (!isLiveApi() || !canWithdrawProposal(expense)) return null;
  return (
    <>
      <Button variant="ghost" className="self-start text-danger-text" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {t("action")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={t("title")}>
          <p className="text-sm text-fg-secondary">{t("body")}</p>
          {withdraw.isError ? <p role="alert" className="text-sm font-semibold text-danger-text">{errorText(withdraw.error)}</p> : null}
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              {t("cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={withdraw.isPending}
              onClick={() =>
                withdraw.mutate(undefined, {
                  onSuccess: () => {
                    toast({ title: t("done"), tone: "success" });
                    setOpen(false);
                    // A withdrawn proposal is closed: back to the ledger's expense list.
                    router.push(socialHref.expenses(expense.scope));
                  },
                })
              }
            >
              {t("confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
