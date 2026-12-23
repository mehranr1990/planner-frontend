"use client";

import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { toast } from "@/components/ui/toast";
import type { Circle } from "@/data/social-domain";
import { useSocialMutation } from "@/data/social-queries";
import { useFlowErrorText } from "../activity/flow-errors";

/** Deletes one private circle label (DELETE /social/circles/{id}); connections are never touched. */
export function CircleDelete({ circle }: { circle: Circle }) {
  const t = useTranslations("SocialActivityFlow.circles");
  const errorText = useFlowErrorText();
  const [open, setOpen] = useState(false);
  const remove = useSocialMutation((repo) => repo.circles.remove(circle.id));
  return (
    <>
      <Button size="icon" variant="ghost" className="text-danger-text" aria-label={t("delete", { name: circle.name })} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Icon icon={Trash2} size={16} />
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={(next) => (next ? undefined : (setOpen(false), remove.reset()))}
        tone="destructive"
        title={t("confirmTitle", { name: circle.name })}
        description={t("confirmBody")}
        confirmLabel={t("confirm")}
        error={remove.isError ? errorText(remove.error) : undefined}
        onConfirm={() =>
          remove.mutateAsync().then(() => {
            toast({ title: t("deleted") });
            setOpen(false);
          })
        }
      />
    </>
  );
}
