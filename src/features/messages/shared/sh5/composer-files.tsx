"use client";

import { Paperclip, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ANNOUNCEMENT_FILE_MAX_BYTES, ANNOUNCEMENT_FILE_MAX_COUNT, announcementFileType } from "@/data/shared/sh5-staging";
import { useMsgFormat } from "../../format";
import { ANNOUNCEMENT_FILE_ACCEPT } from "./announcement-files";

/*
 * Files for a new announcement. They are uploaded (and scanned by the server)
 * when you press Publish; the announcement links only files the server marks
 * READY. A file the server refuses stops the publish with that reason.
 */
export function ComposerFiles({ files, onChange, disabled }: { files: File[]; onChange: (files: File[]) => void; disabled?: boolean }) {
  const t = useTranslations("SharedSh5");
  const f = useMsgFormat();
  const picker = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const add = (picked: FileList | null) => {
    if (!picked) return;
    setProblem(null);
    const next = [...files];
    for (const file of picked) {
      if (!announcementFileType(file)) return setProblem(t("errors.unsupportedType"));
      if (file.size < 1) return setProblem(t("errors.empty"));
      if (file.size > ANNOUNCEMENT_FILE_MAX_BYTES) return setProblem(t("errors.tooLargeLimit", { size: f.bytes(ANNOUNCEMENT_FILE_MAX_BYTES) }));
      if (next.length >= ANNOUNCEMENT_FILE_MAX_COUNT) return setProblem(t("composer.tooMany", { count: ANNOUNCEMENT_FILE_MAX_COUNT }));
      next.push(file);
    }
    onChange(next);
  };

  return (
    <div className="flex flex-col gap-2">
      <input
        ref={picker}
        type="file"
        multiple
        accept={ANNOUNCEMENT_FILE_ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-label={t("files.pick")}
        onChange={(e) => {
          add(e.target.files);
          e.target.value = "";
        }}
      />
      <Button size="sm" variant="secondary" className="self-start" disabled={disabled} onClick={() => picker.current?.click()}>
        <Icon icon={Paperclip} size={16} />
        {t("composer.add")}
      </Button>
      {files.length ? (
        <ul className="flex flex-col gap-1" aria-label={t("composer.list")}>
          {files.map((file, index) => (
            <li key={`${file.name}-${index}`} className="flex items-center gap-2 rounded-xl bg-subtle px-3 py-1.5 text-sm">
              <span className="min-w-0 flex-1 truncate">
                <bdi>{file.name}</bdi>
              </span>
              <span className="shrink-0 text-xs text-fg-secondary">{f.bytes(file.size)}</span>
              <Button size="sm" variant="ghost" disabled={disabled} aria-label={t("composer.remove", { name: file.name })} onClick={() => onChange(files.filter((_, i) => i !== index))}>
                <Icon icon={X} size={16} />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="text-xs text-fg-secondary">{t("composer.hint", { size: f.bytes(ANNOUNCEMENT_FILE_MAX_BYTES) })}</p>
      {problem ? <InlineAlert tone="danger" title={problem} /> : null}
    </div>
  );
}
