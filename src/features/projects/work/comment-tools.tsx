"use client";

import { useQuery } from "@tanstack/react-query";
import { History, Pencil, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, type FormEvent } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { useCommentActions } from "@/data/project-work-queries";
import { RepositoryError } from "@/data/repositories";
import { useRecoveryFormat } from "@/features/recovery/recovery-format";
import { useWorkError } from "./task-work-panels";

/*
 * PRJ-3 · edit, delete and see the history of a task comment. The server decides who may (the author, or a
 * manager); a refusal is explained, never swallowed. A deleted comment leaves the list when the task reloads.
 */
export function CommentTools({ projectId, taskId, commentId, body, canManage }: { projectId: string; taskId: string; commentId: string; body: string; canManage: boolean }) {
  const t = useTranslations("ProjectWork.comments");
  const message = useWorkError();
  const when = useRecoveryFormat();
  const actions = useCommentActions(projectId, taskId);
  const [mode, setMode] = useState<"edit" | "delete" | "history" | null>(null);
  const [text, setText] = useState(body);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setMode(null);
    setError(null);
  };
  const fail = (caught: unknown) => setError(caught instanceof RepositoryError && caught.code === "forbidden" ? t("authorOnly") : message(caught));
  const history = useQuery({ queryKey: ["project-work", projectId, "comment-history", commentId], queryFn: () => actions.history(commentId), enabled: mode === "history", retry: false });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim() || actions.edit.isPending) return;
    setError(null);
    actions.edit.mutate({ commentId, body: text.trim() }, { onSuccess: () => (toast({ title: t("saved") }), close()), onError: fail });
  };
  return (
    <>
      <span className="flex flex-wrap gap-1">
        <Button type="button" size="sm" variant="ghost" className="gap-1" onClick={() => setMode("history")}>
          <Icon icon={History} size={14} />
          {t("history")}
        </Button>
        {canManage ? (
          <>
            <Button type="button" size="sm" variant="ghost" className="gap-1" onClick={() => (setText(body), setMode("edit"))}>
              <Icon icon={Pencil} size={14} />
              {t("edit")}
            </Button>
            <Button type="button" size="sm" variant="ghost" className="gap-1 text-danger-text" onClick={() => setMode("delete")}>
              <Icon icon={Trash2} size={14} />
              {t("delete")}
            </Button>
          </>
        ) : null}
      </span>
      {mode === "edit" ? (
        <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
          <DialogContent title={t("editTitle")} size="md" data-scope="project">
            <form method="post" className="flex flex-col gap-3" onSubmit={submit}>
              <Textarea dir="auto" rows={4} value={text} aria-label={t("editTitle")} onChange={(event) => setText(event.target.value)} />
              {error ? <InlineAlert tone="danger" title={error} /> : null}
              <div className="sticky bottom-0 flex justify-end gap-2 bg-surface pt-2">
                <Button type="button" variant="secondary" onClick={close}>
                  {t("cancel")}
                </Button>
                <Button type="submit" disabled={!text.trim() || text.trim() === body.trim() || actions.edit.isPending}>
                  {t("save")}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
      {mode === "delete" ? (
        <ConfirmDialog
          open
          tone="destructive"
          title={t("deleteTitle")}
          description={t("deleteBody")}
          error={error ?? undefined}
          onOpenChange={(open) => (open ? undefined : close())}
          onConfirm={async () => {
            setError(null);
            try {
              await actions.remove.mutateAsync(commentId);
              toast({ title: t("deleted") });
            } catch (caught) {
              fail(caught);
              throw caught;
            }
          }}
        />
      ) : null}
      {mode === "history" ? (
        <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
          <DialogContent title={t("historyTitle")} size="md" data-scope="project">
            {history.isPending ? <p className="text-sm text-fg-muted">{t("loading")}</p> : null}
            {history.isError ? <InlineAlert tone="warning" title={message(history.error)} /> : null}
            <ol className="flex flex-col gap-3">
              {history.data?.map((version) => (
                <li key={version.revision} className="flex flex-col gap-1 rounded-row bg-subtle p-3">
                  <span className="text-xs font-semibold text-fg-secondary">
                    {t("revision", { n: version.revision })} · <bdi>{version.actor?.name ?? t("someone")}</bdi> · {when.dateTime(version.at)}
                  </span>
                  <p dir="auto" className="text-sm text-fg">
                    {version.body ?? t("removed")}
                  </p>
                </li>
              ))}
            </ol>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
