"use client";

import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { parseDecimalInput } from "@/lib/locale/decimal";
import { compareDecimal } from "./decimal-math";
import { useDecimalText } from "./flow-support";

/*
 * One small form for the three "an amount and a note" writes: edit a draft amount, record a payment made outside the app
 * (optional reference), propose a correction (reason required). The amount is validated as an exact decimal and, where the
 * server states a ceiling, compared exactly against it — no Number maths.
 */

export interface RecordDialogProps {
  title: string;
  description?: ReactNode;
  amountLabel: string;
  initialAmount: string;
  /** Exact ceiling (e.g. the outstanding amount); the server re-checks. */
  max?: string;
  currency: string;
  /** Decimal places the currency allows. */
  scale: number;
  note?: { kind: "reference" | "reason"; label: string; required: boolean };
  submit: string;
  pending: boolean;
  error?: ReactNode;
  onClose: () => void;
  onSubmit: (value: { amount: string; note: string }) => void;
}

export function RecordDialog({ title, description, amountLabel, initialAmount, max, currency, scale, note, submit, pending, error, onClose, onSubmit }: RecordDialogProps) {
  const t = useTranslations("CompanyReimbursementFlow.dialog");
  const text = useDecimalText();
  const [amount, setAmount] = useState(initialAmount);
  const [noteText, setNoteText] = useState("");
  const [touched, setTouched] = useState(false);
  const parsed = parseDecimalInput(amount, scale);
  const amountError = !parsed ? t("amountInvalid", { places: scale }) : max !== undefined && compareDecimal(parsed, max) > 0 ? t("amountTooHigh", { max: text(max, currency) }) : null;
  const noteError = note?.required && !noteText.trim() ? t("noteRequired") : null;
  return (
    <Dialog open onOpenChange={(open) => (open || pending ? undefined : onClose())}>
      <DialogContent title={title} description={description}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (amountError || noteError || !parsed) return;
            onSubmit({ amount: parsed, note: noteText.trim() });
          }}
        >
          <Field invalid={touched && amountError !== null}>
            <FieldLabel>{amountLabel}</FieldLabel>
            <Input dir="ltr" inputMode="decimal" autoFocus value={amount} onChange={(event) => setAmount(event.target.value)} />
            {touched && amountError ? <FieldError>{amountError}</FieldError> : null}
          </Field>
          {note ? (
            <Field invalid={touched && noteError !== null}>
              <FieldLabel>{note.label}</FieldLabel>
              {note.kind === "reason" ? <Textarea dir="auto" value={noteText} onChange={(event) => setNoteText(event.target.value)} /> : <Input dir="auto" value={noteText} onChange={(event) => setNoteText(event.target.value)} />}
              {touched && noteError ? <FieldError>{noteError}</FieldError> : null}
            </Field>
          ) : null}
          {error ? <InlineAlert tone="danger" title={error} /> : null}
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose} disabled={pending}>
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={pending}>
              {submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A required single-line text (the payment-run reference), with the app-moves-no-money reminder in the description. */
export function TextDialog({
  title,
  description,
  label,
  placeholder,
  required,
  submit,
  pending,
  error,
  onClose,
  onSubmit,
}: {
  title: string;
  description?: ReactNode;
  label: string;
  placeholder?: string;
  required: boolean;
  submit: string;
  pending: boolean;
  error?: ReactNode;
  onClose: () => void;
  onSubmit: (value: string) => void;
}) {
  const t = useTranslations("CompanyReimbursementFlow.dialog");
  const [value, setValue] = useState("");
  const [touched, setTouched] = useState(false);
  const missing = required && !value.trim();
  return (
    <Dialog open onOpenChange={(open) => (open || pending ? undefined : onClose())}>
      <DialogContent title={title} description={description}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (!missing) onSubmit(value.trim());
          }}
        >
          <Field invalid={touched && missing}>
            <FieldLabel>{label}</FieldLabel>
            <Input dir="auto" autoFocus value={value} placeholder={placeholder} onChange={(event) => setValue(event.target.value)} />
            {touched && missing ? <FieldError>{t("noteRequired")}</FieldError> : null}
          </Field>
          {error ? <InlineAlert tone="danger" title={error} /> : null}
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose} disabled={pending}>
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={pending}>
              {submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
