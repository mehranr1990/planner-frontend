"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ApiHttpError, hasApiReason } from "@/api/errors";
import { newIdempotencyKey } from "@/api/client";
import { ErrorState } from "@/components/feedback/state-views";

/** One intent retains its key after an uncertain response. Private bodies stay in memory. */
export function useCommandKey() {
  const [getKey] = useState(() => {
    let command: { fingerprint: string; key: string } | null = null;
    return Object.assign((intent: unknown) => {
      const fingerprint = JSON.stringify(intent);
      if (command?.fingerprint !== fingerprint) command = { fingerprint, key: newIdempotencyKey() };
      return command.key;
    }, { reset: () => { command = null; } });
  });
  return getKey;
}

export function RuntimeError({ error, retry }: { error: unknown; retry?(): void }) {
  const t = useTranslations("Personal.runtime");
  const ti=useTranslations("Personal.integration");
  if(error instanceof ApiHttpError&&hasApiReason(error,["CONFIGURATION_UNAVAILABLE","FEATURE_DISABLED","FEATURE_KILLED","CONFIGURED_UPLOAD_LIMIT"]))return <ErrorState title={ti(hasApiReason(error,["CONFIGURATION_UNAVAILABLE"])?"configurationUnknown":hasApiReason(error,["CONFIGURED_UPLOAD_LIMIT"])?"uploadLimitDenied":"configuredActionUnavailable")} onRetry={retry}/>;
  const status = error instanceof ApiHttpError ? error.status : error && typeof error === "object" && "status" in error ? error.status : undefined;
  const kind = status === 409 ? "conflict" : status === 403 ? "denied" : status === 429 ? "rateLimited" : "failed";
  return <ErrorState title={t(kind)} description={kind === "conflict" ? t("conflictHelp") : undefined} onRetry={retry} />;
}

export function RuntimeField({ label, children }: { label: string; children: ReactNode }) {
  return <label className="flex min-w-0 flex-col gap-1.5 text-sm font-semibold text-fg-secondary">{label}{children}</label>;
}

/** Small safe Markdown subset. Raw HTML stays text; links only accept http(s). */
export function SafeMarkdown({ text }: { text: string }) {
  const inline = (line: string) => line.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^\s)]+\))/g).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`")) return <code key={i} className="rounded bg-raised px-1">{part.slice(1, -1)}</code>;
    const link = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(part);
    return link ? <a key={i} href={link[2]} target="_blank" rel="noopener noreferrer" className="underline">{link[1]}</a> : part;
  });
  return <div dir="auto" className="flex min-w-0 flex-col gap-2 whitespace-pre-wrap break-words text-sm text-fg">{text.split("\n").map((line, i) => {
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) return <p key={i} role="heading" aria-level={heading[1].length + 1} className="text-lg font-bold">{inline(heading[2])}</p>;
    return <p key={i}>{inline(line) || "\u00a0"}</p>;
  })}</div>;
}
