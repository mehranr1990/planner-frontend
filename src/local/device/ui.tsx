"use client";

// Small shared pieces of the device panels. Logical (RTL-safe) spacing only; the surrounding page owns direction.
import { useFormatter, useTranslations } from "next-intl";
import { useId, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { isPhraseConfirmed, splitBytes, storageErrorKind } from "./logic";

export const cardClass = "flex flex-col gap-3 rounded-lg border border-outline bg-raised p-4 text-sm text-fg";
export const mutedClass = "text-fg-secondary";

export function useFormatBytes(): (bytes: number) => string {
  const format = useFormatter();
  return (bytes) => {
    const { value, unit } = splitBytes(bytes);
    // The unit stays Latin (KB/MB) in both languages: it is a technical symbol, isolated so RTL does not reorder it.
    return `${format.number(value, { maximumFractionDigits: 1 })} ⁦${unit}⁩`;
  };
}

/** Names what could not be saved and why, from a LocalStorageError kind (anything else reads as "unknown"). */
export function StorageErrorNotice({ error, what }: { error: unknown; what: string }) {
  const t = useTranslations("LocalDevice.storage");
  const kind = storageErrorKind(error);
  return (
    <div role="alert" className="rounded-md border border-outline bg-danger-soft p-3 text-danger-text">
      <p className="font-semibold">{t("errorSaving", { what })}</p>
      <p>{t(`errors.${kind}`)}</p>
    </div>
  );
}

/** A failure sentence from the caller plus the reason (storage kind) when the error carries one. */
export function FailureNotice({ message, error }: { message: string; error?: unknown }) {
  const t = useTranslations("LocalDevice.storage");
  const kind = error === undefined ? null : storageErrorKind(error);
  return (
    <div role="alert" className="rounded-md border border-outline bg-danger-soft p-3 text-danger-text">
      <p className="font-semibold">{message}</p>
      {kind && kind !== "unknown" ? <p>{t(`errors.${kind}`)}</p> : null}
    </div>
  );
}

/**
 * The typed-confirmation gate. The action button stays disabled until the exact phrase is typed; `onConfirm`
 * can never run otherwise, even from a keyboard submit.
 */
export function TypedConfirm({
  phrase,
  prompt,
  label,
  actionLabel,
  busyLabel,
  busy,
  onConfirm,
  onCancel,
  cancelLabel,
  extraGate = true,
  children,
}: {
  phrase: string;
  prompt: string;
  label: string;
  actionLabel: string;
  busyLabel: string;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  cancelLabel: string;
  /** Additional condition (e.g. an "I understand" checkbox). */
  extraGate?: boolean;
  children?: ReactNode;
}) {
  const [value, setValue] = useState("");
  const id = useId();
  const ok = isPhraseConfirmed(value, phrase) && extraGate && !busy;
  return (
    <form method="post"
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) onConfirm();
      }}
    >
      <p>{prompt}</p>
      {children}
      <label htmlFor={id} className="flex flex-col gap-1">
        <span>{label}</span>
        <input
          id={id}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          dir="auto"
          disabled={busy}
          className="min-h-touch rounded-md border border-outline bg-transparent px-3"
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="destructive" size="sm" disabled={!ok}>
          {busy ? busyLabel : actionLabel}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
          {cancelLabel}
        </Button>
      </div>
    </form>
  );
}

/** Blob -> download through a temporary link (baseline; no File System Access API needed). */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke later: some browsers start the download asynchronously.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
