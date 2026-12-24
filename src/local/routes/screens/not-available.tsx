"use client";

import { bootMessages as m, bt } from "../../boot/messages";
import { useBootLang } from "../../boot/use-lang";

export function NotAvailableNotice({ compact = false, feature }: { compact?: boolean; feature?: string }) {
  const lang = useBootLang();
  return (
    <section data-local-screen="not-available" role="status" className={compact ? "p-3 text-sm text-fg-secondary" : "mx-auto max-w-[560px] p-6"}>
      <h1 className={compact ? "font-medium text-fg" : "text-xl font-semibold text-fg"}>{bt(m.notAvailableTitle, lang)}</h1>
      <p className="mt-2 text-fg-secondary">{bt(m.notAvailableBody, lang)}</p>
      {feature ? <p dir="ltr" className="mt-1 text-xs text-fg-secondary">{feature}</p> : null}
    </section>
  );
}

export default function NotAvailableScreen() {
  return <NotAvailableNotice />;
}
