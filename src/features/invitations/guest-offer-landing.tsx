"use client";

import { useTranslations } from "next-intl";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { useRepositories } from "@/data/provider";
import { projectHref } from "@/features/navigation/contexts";
import { useRecoveryFormat } from "@/features/recovery/recovery-format";
import { UtilityCard } from "@/design-system/surfaces/utility-card";

/*
 * FND-3 · /invitations/guest?id=…#proof=…&rev=… — the signed-in recipient of a Project guest offer.
 * The proof lives only in the URL fragment (never sent to a server by navigation, never stored); it
 * is read once into memory and removed from the address bar. Preview shows only what the server
 * discloses (that this is a Project guest offer and when it lapses); nothing is joined until
 * Accept, and accepting grants only the resources the offer names, never Project membership.
 * Every failure reads the same: the page does not say whether an offer or an account exists.
 */
export function GuestOfferLanding() {
  const t = useTranslations("Invitations.guest");
  const router = useRouter();
  const id = useSearchParams().get("id") ?? "";
  const { guestAccess } = useRepositories();
  const format = useRecoveryFormat();
  const [held, setHeld] = useState<{ proof: string; revision: number } | null>(null);
  const [preview, setPreview] = useState<{ expiresAt: string } | "failed" | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<"declined" | null>(null);

  useEffect(() => {
    const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const proof = fragment.get("proof");
    const revision = Number(fragment.get("rev"));
    if (window.location.hash) window.history.replaceState(null, "", window.location.pathname + window.location.search);
    // Every failure, including a broken link, resolves the same way (no hint whether an offer exists).
    const check = id && proof && Number.isInteger(revision) ? guestAccess.preview(proof) : Promise.reject(new Error("broken link"));
    check.then(
      (value) => {
        setHeld({ proof: proof!, revision });
        setPreview(value);
      },
      () => setPreview("failed"),
    );
  }, [id, guestAccess]);

  const answer = async (accept: boolean) => {
    if (!held || busy) return;
    setBusy(true);
    try {
      if (accept) {
        const { projectId, taskId } = await guestAccess.accept(id, held.proof, held.revision);
        toast({ title: t("accepted"), tone: "success" });
        router.replace(projectId && taskId ? `${projectHref(projectId)}/tasks/${taskId}` : projectId ? projectHref(projectId) : "/projects");
      } else {
        await guestAccess.decline(id, held.proof, held.revision);
        setDone("declined");
      }
    } catch {
      setPreview("failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto flex w-full max-w-lg flex-col gap-4 p-4">
      <h1 className="type-title text-fg">{t("title")}</h1>
      {preview === null ? <Skeleton className="h-28 rounded-row" /> : null}
      {preview === "failed" ? <InlineAlert tone="warning" title={t("unavailable")} description={t("unavailableHint")} /> : null}
      {done === "declined" ? <InlineAlert tone="info" title={t("declined")} /> : null}
      {preview && preview !== "failed" && !done ? (
        <UtilityCard as="section" tone="surface" className="gap-3 p-5">
          <p className="text-sm text-fg">{t("body")}</p>
          <p className="text-xs font-medium text-fg-secondary">{t("expires", { when: format.dateTime(preview.expiresAt) })}</p>
          <p className="text-xs font-medium text-fg-secondary">{t("limited")}</p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void answer(true)} disabled={busy}>
              {t("accept")}
            </Button>
            <Button variant="secondary" onClick={() => void answer(false)} disabled={busy}>
              {t("decline")}
            </Button>
          </div>
        </UtilityCard>
      ) : null}
    </main>
  );
}
