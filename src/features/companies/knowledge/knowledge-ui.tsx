"use client";

import { useTranslations } from "next-intl";
import { useRef, type ReactNode } from "react";
import { newIdempotencyKey } from "@/api/client";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { cn } from "@/lib/cn";
import { knowledgeErrorKey } from "./knowledge-errors";

/** One stable id per distinct set of inputs (resource id + Idempotency-Key): a retry replays the same request. */
export function useActionId() {
  const held = useRef<{ fingerprint: string; id: string } | null>(null);
  return (fingerprint: string): string => {
    if (!held.current || held.current.fingerprint !== fingerprint) held.current = { fingerprint, id: newIdempotencyKey() };
    return held.current.id;
  };
}

export function Pill({ tone, children }: { tone: "neutral" | "success" | "danger" | "info" | "warning"; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-pill px-2 py-0.5 text-xs font-bold",
        tone === "success" && "bg-success-soft text-success-text",
        tone === "danger" && "bg-danger-soft text-danger-text",
        tone === "warning" && "bg-warning-soft text-warning-text",
        tone === "info" && "bg-scope-soft text-scope-deep",
        tone === "neutral" && "bg-subtle text-fg-secondary",
      )}
    >
      {children}
    </span>
  );
}

/** The refusal of a failed call, always said as a refusal. */
export function ErrorNote({ error }: { error: unknown }) {
  const t = useTranslations("CompanyKnowledgeFlow");
  const te = useTranslations("CompanyKnowledgeFlow.errors");
  if (!error) return null;
  return <InlineAlert tone="danger" title={t("failed")} description={te(knowledgeErrorKey(error))} />;
}

/** The refusal text for a confirm dialog. */
export function useErrorText() {
  const t = useTranslations("CompanyKnowledgeFlow.errors");
  return (error: unknown) => (error ? t(knowledgeErrorKey(error)) : undefined);
}

export function sizeLabel(bytes: number | null): string {
  if (bytes === null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1_048_576) return `${Math.ceil(bytes / 1024)} KB`;
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}
