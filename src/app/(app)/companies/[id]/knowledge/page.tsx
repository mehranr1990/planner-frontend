import { Suspense } from "react";
import { KnowledgeScreen } from "@/features/companies/knowledge/knowledge-screen";

// Localised from the preferences cookie, like every shell route: opt out of
// instant validation (see the root layout).
export const instant = false;

/** CO-07 · Knowledge base: /companies/[id]/knowledge (inside the company gate). */
export default function CompanyKnowledgePage() {
  return (
    // The live screen reads ?dept= (the knowledge context).
    <Suspense fallback={null}>
      <KnowledgeScreen />
    </Suspense>
  );
}
