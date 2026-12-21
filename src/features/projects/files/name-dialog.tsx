"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

/*
 * FND-5 · One small "name it" dialog for folder and file names (create /
 * rename). The server owns validation; this only blocks an empty name and
 * shows a refused submit inline instead of closing.
 */
export function NameDialog({
  title,
  label,
  initial = "",
  confirmLabel,
  cancelLabel,
  maxLength,
  failedMessage,
  onSubmit,
  onClose,
  scope,
}: {
  title: string;
  label: string;
  initial?: string;
  confirmLabel: string;
  cancelLabel: string;
  maxLength: number;
  failedMessage: string;
  onSubmit: (name: string) => Promise<unknown>;
  onClose: () => void;
  scope?: string;
}) {
  const [name, setName] = useState(initial);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const trimmed = name.trim();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!trimmed || pending) return;
    setPending(true);
    setFailed(false);
    try {
      await onSubmit(trimmed);
      onClose();
    } catch {
      setFailed(true);
      setPending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent title={title} size="sm" data-scope={scope}>
        <form onSubmit={submit} method="post" className="flex flex-col gap-4">
          <Field invalid={failed}>
            <FieldLabel>{label}</FieldLabel>
            <Input
              value={name}
              maxLength={maxLength}
              autoFocus
              onChange={(event) => setName(event.target.value)}
            />
            {failed ? <FieldError>{failedMessage}</FieldError> : null}
          </Field>
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={onClose}
              disabled={pending}
            >
              {cancelLabel}
            </Button>
            <Button
              type="submit"
              disabled={!trimmed || trimmed === initial.trim() || pending}
            >
              {confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
