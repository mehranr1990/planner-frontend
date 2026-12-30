"use client";

import { Paperclip } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { toast } from "@/components/ui/toast";
import { useRepositories } from "@/data/provider";
import { useFileActions, useFileLibrary } from "@/data/project-queries";
import type { ProjectFile } from "@/data/project-domain";
import { useProject } from "../project-gate";

/*
 * The files of one goal or document: add one here; versions and delete stay on the Files screen. Shown only where
 * the repository can say what a file belongs to (on the device).
 */
export function RecordFiles({ target }: { target: NonNullable<ProjectFile["target"]> }) {
  const { files } = useRepositories();
  return files.recordTargets ? <Attached target={target} /> : null;
}

function Attached({ target }: { target: NonNullable<ProjectFile["target"]> }) {
  const t = useTranslations("ProjectWork.recordFiles");
  const { project, capabilities } = useProject();
  const library = useFileLibrary(project.id);
  const actions = useFileActions(project.id);
  const input = useRef<HTMLInputElement>(null);
  if (!library.data) return null;
  const attached = library.data.files.filter((file) => file.target?.kind === target.kind && file.target.id === target.id);

  const add = (file: File) => {
    // The same name again is the next version of that file, never a second copy beside it.
    const existing = attached.find((candidate) => candidate.name === file.name);
    actions.upload.mutate(
      { name: file.name, sizeBytes: file.size, folderId: existing?.folderId ?? null, file, ...(existing ? { asNewVersionOf: existing.id } : { target }) },
      {
        onSuccess: () => toast({ tone: "success", title: t(existing ? "newVersion" : "added") }),
        onError: (error) => toast({ tone: "danger", title: t("failed"), ...(error instanceof Error && "fileName" in error ? { description: error.message } : {}) }),
      },
    );
  };

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {attached.map((file) => (
        <Link
          key={file.id}
          href={`/projects/${encodeURIComponent(project.id)}/files?file=${encodeURIComponent(file.id)}`}
          className="inline-flex min-h-7 max-w-full items-center gap-1 rounded-pill bg-surface px-2.5 text-xs font-bold text-scope-deep inset-ring inset-ring-line hover:underline focus-visible:focus-ring"
        >
          <bdi className="truncate">{file.name}</bdi>
        </Link>
      ))}
      {capabilities.uploadFile ? (
        <>
          <input
            ref={input}
            type="file"
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) add(file);
            }}
          />
          <Button type="button" size="sm" variant="ghost" className="gap-2" disabled={actions.upload.isPending} onClick={() => input.current?.click()}>
            <Icon icon={Paperclip} size={14} />
            {t("add")}
          </Button>
        </>
      ) : null}
    </div>
  );
}
