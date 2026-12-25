"use client";

import { useRouter } from "next/navigation";
import { isLocalTree } from "@/api/local-tree";
import { useTranslations } from "next-intl";
import { createElement } from "react";
import { toast } from "@/components/ui/toast";
import { useDeletionStatusReader } from "@/data/personal-services-queries";
import { useRecoveryFormat } from "./recovery-format";

/*
 * FND-1 · After a Project / Team / Company delete request: read the server's own recovery
 * deadline (the custodian's status), say exactly when recovery ends, and land on "Recently
 * deleted" where the Recover action is. Reading the deadline is best-effort: the delete has
 * already succeeded, so a failed read only drops the exact time from the notice.
 */
export function useAnnounceDeletion() {
  const t = useTranslations("Recovery");
  const router = useRouter();
  const format = useRecoveryFormat();
  const readDeadline = useDeletionStatusReader();
  return async (kind: "PROJECT" | "TEAM" | "COMPANY", id: string, title: string) => {
    const deadline = await readDeadline(kind, id);
    toast({
      title,
      description: createElement("span", null, deadline ? t("scheduled", { when: format.dateTime(deadline) }) : t("scheduledUnknown")),
      duration: 10_000,
    });
    // The local tree serves it under its own mapped root (/personal) so the navigation stays on this device.
    router.push(isLocalTree() ? "/personal/recently-deleted" : "/recently-deleted");
  };
}
