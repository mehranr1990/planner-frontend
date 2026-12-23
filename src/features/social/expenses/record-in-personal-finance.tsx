"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { Settlement } from "@/data/social-domain";
import { useFinanceFormat } from "@/features/finance/use-finance-format";
import { stagePrivateDraft } from "@/features/personal-runtime/private-drafts";
import { sheetHref } from "@/features/sheets/sheet-params";

/*
 * BL-06 (no settlement-posting endpoint exists, and none is invented): after a confirmed
 * settlement the payer may open the EXISTING Personal expense form prefilled. Nothing is
 * saved until the person confirms there (POST /finance/transactions via the Personal
 * adapter). Only Rial amounts that are exactly representable in the person's Personal
 * display unit are offered; no rounding, no conversion. The Personal form records
 * expenses only, so a received payment is not offered.
 */

export type FinanceRecordOffer = { kind: "offer"; line: string } | { kind: "none"; reason: "inexact" | "currency" | "received" | "unconfirmed" };

/** The Personal quick-add line ("<amount> <title> #other"), amount in the display unit, or why it cannot be offered. */
export function financeRecordOffer(s: Pick<Settlement, "status" | "currency" | "amount" | "from" | "scopeName">, unit: "rial" | "toman", title: string): FinanceRecordOffer {
  if (s.status !== "confirmed") return { kind: "none", reason: "unconfirmed" };
  if (s.from.id !== "me") return { kind: "none", reason: "received" };
  // Live ledgers record Rial in minor units (scale 2); the Personal form takes whole Rial or whole Toman.
  if (s.currency !== "irr") return { kind: "none", reason: "currency" };
  if (!Number.isSafeInteger(s.amount) || s.amount <= 0 || s.amount % 100 !== 0) return { kind: "none", reason: "inexact" };
  const rial = s.amount / 100;
  if (unit === "toman" && rial % 10 !== 0) return { kind: "none", reason: "inexact" };
  const typed = unit === "toman" ? rial / 10 : rial;
  const label = title.replace(/#/gu, " ").replace(/\s+/g, " ").trim();
  return { kind: "offer", line: `${typed} ${label} #other`.replace(/\s+/g, " ").trim() };
}

export function RecordInPersonalFinance({ settlement: s }: { settlement: Settlement }) {
  const t = useTranslations("SocialFinanceFlow.finance");
  const tSocial = useTranslations("Social.settle");
  const router = useRouter();
  const { currency } = useFinanceFormat();
  const offer = financeRecordOffer(s, currency, [tSocial("title"), s.scopeName].filter(Boolean).join(" "));
  if (offer.kind === "none") {
    if (offer.reason === "unconfirmed") return null;
    return <p className="text-xs text-fg-muted">{t(offer.reason === "inexact" ? "inexact" : offer.reason === "currency" ? "unsupportedCurrency" : "receivedNote")}</p>;
  }
  return (
    <div className="flex flex-col gap-1">
      <Button
        size="sm"
        variant="ghost"
        className="self-start"
        onClick={() => {
          // The handoff stays in this page's memory (never a URL); the Personal sheet shows it for confirmation.
          stagePrivateDraft("sheet:expense", { text: offer.line });
          router.push(sheetHref("/personal/finance", "", "expense"));
        }}
      >
        {t("record")}
      </Button>
      <p className="text-xs text-fg-muted">{t("note")}</p>
    </div>
  );
}
