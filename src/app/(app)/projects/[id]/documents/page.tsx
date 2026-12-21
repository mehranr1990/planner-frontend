import { DocumentsScreen } from "@/features/projects/documents/documents-screen";

// Localised from the preferences cookie, like every shell route: opt out of
// instant validation (see the root layout).
export const instant = false;

/** PRJ-5 · Project documents: /projects/[id]/documents. */
export default function ProjectDocumentsPage() {
  return <DocumentsScreen />;
}
