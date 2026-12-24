"use client";

import Link from "next/link";
import { bootMessages as m, bt } from "../../boot/messages";
import { useBootLang } from "../../boot/use-lang";

export default function LocalNotFound() {
  const lang = useBootLang();
  return (
    <section data-local-screen="not-found" className="mx-auto max-w-[560px] p-6">
      <h1 className="text-xl font-semibold text-fg">{bt(m.notFoundTitle, lang)}</h1>
      <p className="mt-2 text-fg-secondary">{bt(m.notFoundBody, lang)}</p>
      <Link href="/personal/tasks" className="mt-4 inline-block underline">
        {bt(m.goTasks, lang)}
      </Link>
    </section>
  );
}
