"use client";

import { Fragment, type ReactNode } from "react";
import { isSharedNotEnabled } from "@/api/errors";
import { MessagingError } from "@/data/messaging-repositories";

/** The message-key (under SharedSh2.common.errors) for a failed read. */
export function errorKey(error: unknown): "forbidden" | "notFound" | "rateLimited" | "invalid" | "notEnabled" | "generic" {
  if (isSharedNotEnabled(error)) return "notEnabled";
  if (error instanceof MessagingError) {
    if (error.code === "forbidden") return "forbidden";
    if (error.code === "not-found") return "notFound";
    if (error.code === "invalid") return "invalid";
    if (error.code === "unavailable" && error.message === "rate-limited") return "rateLimited";
  }
  return "generic";
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Highlights every case-insensitive occurrence of `query` (Persian and English
 * alike; the server matches the same way, so nothing is highlighted that it did
 * not match). Long text is cut to a window around the first match.
 */
export function highlightMatches(text: string, query: string, window = 90): ReactNode {
  const q = query.trim();
  if (!q) return text;
  const first = text.toLocaleLowerCase().indexOf(q.toLocaleLowerCase());
  let shown = text;
  let lead = false;
  let tail = false;
  if (first > window) {
    shown = text.slice(first - Math.floor(window / 2));
    lead = true;
  }
  if (shown.length > window * 4) {
    shown = shown.slice(0, window * 4);
    tail = true;
  }
  const parts = shown.split(new RegExp(`(${escape(q)})`, "gi"));
  return (
    <>
      {lead ? "…" : null}
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <mark key={index} className="rounded-sm bg-warning-soft text-fg">
            {part}
          </mark>
        ) : (
          <Fragment key={index}>{part}</Fragment>
        ),
      )}
      {tail ? "…" : null}
    </>
  );
}
