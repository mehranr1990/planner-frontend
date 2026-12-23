"use client";

import { Eraser } from "lucide-react";
import { useTranslations } from "next-intl";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { toast } from "@/components/ui/toast";
import { useEraseEmployeeCase, useStaffPrivacyAvailable } from "@/data/company-staff-privacy-queries";
import { useCompany } from "../company-gate";
import { usePrivacyErrorText } from "./privacy-ui";

/*
 * P06-D · Erasing a corrective case. Destructive and final: the reason, the evidence and the text of every entry are
 * cleared on the server; who, when and the state stay. The subject cannot erase their own case (the server refuses
 * it), so they only get a note; the manager who issued the case or its reviewer gets the button. The server decides
 * (404 when not visible, 409 while a legal hold or retention obligation is open) and that refusal is said as it comes.
 */
export function EraseCaseControl({ caseId, erased, subject, canErase }: { caseId: string; erased: boolean; subject: boolean; canErase: boolean }) {
  const t = useTranslations("CompanyStaffPrivacy.case");
  const available = useStaffPrivacyAvailable();
  const { company } = useCompany();
  const erase = useEraseEmployeeCase(company.id);
  const errorText = usePrivacyErrorText();
  if (!available) return null;
  if (erased) return <p className="text-xs font-semibold text-fg-secondary">{t("erased")}</p>;
  if (subject) return <p className="text-xs font-semibold text-fg-secondary">{t("subjectNote")}</p>;
  if (!canErase) return null;
  return (
    <ConfirmDialog
      title={t("title")}
      description={
        <span className="flex flex-col gap-2">
          <span>{t("body")}</span>
          <span>{t("kept")}</span>
          <span className="font-semibold">{t("final")}</span>
        </span>
      }
      confirmLabel={t("confirm")}
      tone="destructive"
      icon={Eraser}
      error={errorText(erase.error)}
      onOpenChange={(open) => (open ? erase.reset() : undefined)}
      onConfirm={() => erase.mutateAsync(caseId).then(() => toast({ title: t("done") }))}
      trigger={
        <Button size="sm" variant="secondary" className="gap-1.5 bg-surface">
          <Icon icon={Eraser} size={14} />
          {t("erase")}
        </Button>
      }
    />
  );
}
