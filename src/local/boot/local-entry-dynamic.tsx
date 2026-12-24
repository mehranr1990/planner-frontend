"use client";

import dynamic from "next/dynamic";

// Spike variant A (S2): the body is browser-only, so the static document ships only this shell.
const LocalEntry = dynamic(() => import("./local-entry").then((m) => m.LocalEntry), {
  ssr: false,
  loading: () => <div aria-busy="true" data-local-boot="" className="min-h-dvh bg-canvas" />,
});

export function LocalEntryDynamic() {
  return <LocalEntry />;
}
