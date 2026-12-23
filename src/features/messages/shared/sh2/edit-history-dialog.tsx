"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { MessagingError } from "@/data/messaging-repositories";
import { useSh2History } from "@/data/shared/sh2-queries";
import { useMsgFormat } from "../../format";
import { errorKey } from "./sh2-shared";

/*
 * SH-2 · Edit history of one of MY messages (text: message-details/revisions,
 * caption of a media message: media-messages/revisions). The server decides:
 * author only; 403 for anyone else, 404 when the message is not visible. What
 * it returns is listed newest first, nothing is added: a message that was never
 * edited shows an honest empty state, never a "version 1".
 */
export function EditHistoryDialog({ conversationId, messageId, media, onClose }: { conversationId: string; messageId: string; media: boolean; onClose: () => void }) {
  const t = useTranslations("SharedSh2.history");
  const tCommon = useTranslations("SharedSh2.common");
  const f = useMsgFormat();
  const history = useSh2History(conversationId, messageId, media, true);
  const refused = history.error instanceof MessagingError && history.error.code === "forbidden";
  const gone = history.error instanceof MessagingError && history.error.code === "not-found";
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent title={t("title")} description={media ? t("mediaDescription") : t("description")} size="sm">
        <div aria-live="polite" className="flex max-h-[60vh] flex-col gap-3 overflow-y-auto">
          {history.isPending ? (
            <p role="status" className="text-sm text-fg-secondary">
              {t("loading")}
            </p>
          ) : history.isError ? (
            <div role="alert" className="flex flex-col items-start gap-2">
              <p className="text-sm text-fg-secondary">{refused ? t("forbidden") : gone ? t("notFound") : tCommon(`errors.${errorKey(history.error)}`)}</p>
              {!refused && !gone ? (
                <Button size="sm" variant="secondary" onClick={() => void history.refetch()}>
                  {tCommon("retry")}
                </Button>
              ) : null}
            </div>
          ) : history.data.entries.length === 0 ? (
            <p className="text-sm text-fg-secondary">{t("empty")}</p>
          ) : (
            <>
              {history.data.truncated ? <p className="text-xs text-fg-secondary">{t("truncated")}</p> : null}
              <ol className="flex flex-col gap-2">
                {history.data.entries.map((entry) => (
                  <li key={entry.revision} className="flex flex-col gap-1 rounded-2xl bg-subtle p-3">
                    <span className="flex flex-wrap items-center gap-2 text-xs text-fg-secondary">
                      <span className="font-bold">{t("revision", { revision: f.number(entry.revision) })}</span>
                      <span>{t("editedAt", { when: `${f.date(entry.editedAt, "short")} ${f.time(entry.editedAt)}` })}</span>
                    </span>
                    {entry.text === null ? (
                      <span className="text-sm italic text-fg-secondary">{t("captionRemoved")}</span>
                    ) : (
                      <span dir="auto" className="whitespace-pre-wrap break-words text-sm">
                        {entry.text}
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
