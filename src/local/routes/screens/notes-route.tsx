"use client";

// Mirrors personal/notes/page.tsx and personal/notes/[id]/page.tsx: the real screen, with `personalGap` served
// locally for this subtree only (notes + folders real, reporting honestly unavailable, the rest refusing).
import { useMemo } from "react";
import { DataProvider, useRepositories } from "@/data/provider";
import { NotesScreen } from "@/features/notes/notes-screen";
import { bt } from "../../boot/messages";
import { useBootLang } from "../../boot/use-lang";
import { makeRepoContext } from "../../repos/shared/context";
import { useLocalProfile } from "../../repos";
import { NotAvailableNotice } from "./not-available";
import { createLocalPersonalGap } from "./notes-personal-gap";

// Own strings (the boot catalogue is not mine): reporting a note reaches moderators on the server.
const reportOffline = {
  fa: "گزارش‌دادن این یادداشت به مدیران فقط با اتصال به اینترنت ممکن است؛ یادداشت‌ها، پوشه‌ها و تاریخچه روی همین دستگاه کار می‌کنند.",
  en: "Reporting this note to moderators needs an internet connection; notes, folders and history work on this device.",
};

export default function NotesRoute({ params }: { params: Record<string, string> }) {
  const repositories = useRepositories();
  const { db } = useLocalProfile();
  const lang = useBootLang();
  const scoped = useMemo(() => (db ? { ...repositories, personalGap: createLocalPersonalGap(db, makeRepoContext()) } : null), [db, repositories]);
  if (!scoped) return <NotAvailableNotice compact feature="notes" />;
  return (
    <DataProvider repositories={scoped}>
      <NotesScreen noteId={params.id} />
      {params.id ? (
        <p data-local-notice="report-offline" className="mt-2 text-xs text-fg-muted">
          {bt(reportOffline, lang)}
        </p>
      ) : null}
    </DataProvider>
  );
}
