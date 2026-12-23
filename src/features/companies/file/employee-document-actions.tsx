"use client";

import { Download, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { toast } from "@/components/ui/toast";
import { useDownloadEmployeeDocument, useRemoveEmployeeDocument, useStaffPrivacyAvailable } from "@/data/company-staff-privacy-queries";
import type { FileDocument } from "@/data/company-domain";
import { useCompany } from "../company-gate";
import { PrivacyErrorNote, saveBlob, usePrivacyErrorText } from "./privacy-ui";

/*
 * P06-D · Per-document Download and Remove on the sealed employee file. Download saves the server's real bytes (the
 * server re-checks the grant, that the file is READY and its scan state, and logs it); Remove is for the holder of an
 * HR grant only and needs a confirmation (the contract carries no reason). Nothing is hidden or removed from the list
 * until the server has answered and the file is read again.
 */
export function EmployeeDocumentActions({ personId, document, canRemove, canWrite }: { personId: string; document: FileDocument; canRemove: boolean; canWrite: boolean }) {
  const t = useTranslations("CompanyStaffPrivacy.document");
  const available = useStaffPrivacyAvailable();
  const { company } = useCompany();
  const download = useDownloadEmployeeDocument(company.id);
  const remove = useRemoveEmployeeDocument(company.id);
  const errorText = usePrivacyErrorText();
  if (!available) return null;
  return (
    <>
      <div className="flex shrink-0 items-center gap-1">
        {document.readable ? (
          <Button
            variant="ghost"
            size="sm"
            className="gap-1.5"
            aria-label={t("downloadLabel", { name: document.name })}
            disabled={download.isPending}
            onClick={() =>
              download.mutate(
                { personId, document: { id: document.id, name: document.name } },
                {
                  onSuccess: (result) => {
                    saveBlob(result.file, result.name);
                    toast({ title: t("downloaded"), description: result.name });
                  },
                },
              )
            }
          >
            <Icon icon={Download} size={14} />
            {t("download")}
          </Button>
        ) : null}
        {canRemove && canWrite ? (
          <ConfirmDialog
            title={t("removeTitle", { name: document.name })}
            description={t("removeBody")}
            confirmLabel={t("remove")}
            tone="destructive"
            error={errorText(remove.error)}
            onOpenChange={(open) => (open ? remove.reset() : undefined)}
            onConfirm={() => remove.mutateAsync({ personId, documentId: document.id }).then(() => toast({ title: t("removed") }))}
            trigger={
              <Button variant="ghost" size="sm" className="gap-1.5" aria-label={t("removeLabel", { name: document.name })}>
                <Icon icon={Trash2} size={14} />
                {t("remove")}
              </Button>
            }
          />
        ) : null}
      </div>
      {download.isError ? (
        <div className="basis-full">
          <PrivacyErrorNote error={download.error} />
        </div>
      ) : null}
    </>
  );
}
