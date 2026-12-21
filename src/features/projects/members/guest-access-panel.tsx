"use client";

import { Copy, Link2, UserPlus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { InlineAlert, InlineAlertAction } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { getPlannerNow } from "@/data/clock";
import { recipientReasonOf } from "@/data/api/api-guest-access";
import type { GuestCapability, GuestGrantItem, GuestOfferItem } from "@/data/personal-services";
import { serviceKeys, useGuestAccess } from "@/data/personal-services-queries";
import { useProjectTasks } from "@/data/project-queries";
import { useRepositories } from "@/data/provider";
import { useRecoveryFormat } from "@/features/recovery/recovery-format";
import { useProject } from "../project-gate";

/*
 * FND-3 · Guest access (Project Guests). The recipient is named by e-mail and must already have a verified
 * Planexa account: the server answers with the real offer, or says plainly that the address is not
 * registered / not verified / not eligible (nothing is created and no e-mail is sent in those cases).
 * Offers and granted access are read from the server, so they survive reload, navigation and a new
 * session; only the one-time link of an offer issued in this session can be shown (it is never stored).
 * Access is limited to the chosen task or the project's read view; it is never Project membership.
 */

const DAYS = [7, 30, 90] as const;

export function GuestAccessPanel() {
  const t = useTranslations("Members.guestAccess");
  const { project } = useProject();
  const { guestAccess } = useRepositories();
  const tasks = useProjectTasks(project.id, {});
  const format = useRecoveryFormat();
  const [email, setEmail] = useState("");
  const [target, setTarget] = useState("project");
  const [days, setDays] = useState<(typeof DAYS)[number]>(30);
  const [caps, setCaps] = useState<ReadonlySet<GuestCapability>>(new Set(["read"]));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [links, setLinks] = useState<Readonly<Record<string, string>>>({});
  const list = useGuestAccess(project.id);
  const queryClient = useQueryClient();
  const reload = () => queryClient.invalidateQueries({ queryKey: serviceKeys.guestAccess(project.id) });
  const isTask = target !== "project";

  const toggle = (cap: GuestCapability, on: boolean) => setCaps((current) => new Set(on ? [...current, cap] : [...current].filter((item) => item !== cap)));
  const allowed: GuestCapability[] = isTask ? ["comment", "update", "complete", "file.read"] : ["comment", "file.read"];

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const capabilities = ["read" as const, ...allowed.filter((cap) => caps.has(cap))];
      const { offer, proof } = await guestAccess.invite(project.id, {
        email,
        target: isTask ? { kind: "TASK", id: target } : { kind: "PROJECT", id: project.id },
        capabilities,
        grantExpiresAt: new Date(Date.parse(getPlannerNow()) + days * 86_400_000).toISOString(),
      });
      if (proof) setLinks((current) => ({ ...current, [offer.id]: `${window.location.origin}/invitations/guest?id=${encodeURIComponent(offer.id)}#proof=${encodeURIComponent(proof)}&rev=${offer.revision}` }));
      setEmail("");
      toast({ title: t("created") });
      await reload();
    } catch (caught) {
      const reason = recipientReasonOf(caught);
      setError(reason ? t(`reason.${reason}`) : t("failed"));
    } finally {
      setPending(false);
    }
  };

  const revokeOffer = async (offer: GuestOfferItem) => {
    try {
      await guestAccess.revokeOffer(project.id, offer.id);
      setLinks((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== offer.id)));
      toast({ title: t("revoked") });
    } catch {
      toast({ title: t("revokeFailed"), tone: "danger" });
    } finally {
      await reload();
    }
  };

  const revokeGrant = async (grant: GuestGrantItem) => {
    try {
      await guestAccess.revokeGrant(project.id, grant.id, grant.revision);
      toast({ title: t("revoked") });
    } catch {
      toast({ title: t("revokeFailed"), tone: "danger" });
    } finally {
      await reload();
    }
  };

  const taskTitle = (target: { kind: string; id: string }) => {
    if (target.kind === "PROJECT") return t("wholeProject");
    const task = (tasks.data?.tasks ?? []).find((item) => item.id === target.id);
    return task ? task.title : t("aTask");
  };
  const rights = (capabilities: readonly string[]) => (capabilities as readonly GuestCapability[]).map((cap) => t(`cap.${cap}`)).join(" · ");
  const now = Date.parse(getPlannerNow());
  // An unanswered offer past either deadline no longer works, whatever the server's sweep has recorded yet.
  const offerState = (offer: GuestOfferItem) => (offer.state === "PENDING" && (Date.parse(offer.expiresAt) <= now || Date.parse(offer.grantExpiresAt) <= now) ? "EXPIRED" : offer.state);
  const offers = (list.data?.offers ?? []).filter((offer) => offer.state !== "ACCEPTED");
  const grants = list.data?.grants ?? [];

  const copy = (link: string) => {
    void navigator.clipboard?.writeText(link).then(
      () => toast({ title: t("copied") }),
      () => toast({ title: t("copyFailed"), tone: "danger" }),
    );
  };

  return (
    <section aria-labelledby="guest-access" className="flex flex-col gap-3 rounded-[28px] bg-surface p-4">
      <div className="flex flex-col gap-1">
        <h2 id="guest-access" className="text-sm font-bold text-fg">
          {t("title")}
        </h2>
        <p className="text-xs font-medium text-fg-secondary">{t("intro")}</p>
      </div>
      <form method="post" onSubmit={submit} className="flex flex-col gap-3">
        <Field>
          <FieldLabel>{t("email")}</FieldLabel>
          <Input type="email" dir="ltr" autoComplete="off" inputMode="email" value={email} onChange={(event) => setEmail(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel>{t("target")}</FieldLabel>
          <Select value={target} onValueChange={(value) => setTarget(value)}>
            <SelectItem value="project">{t("wholeProject")}</SelectItem>
            {(tasks.data?.tasks ?? []).map((task) => (
              <SelectItem key={task.id} value={task.id}>
                <bdi>{task.title}</bdi>
              </SelectItem>
            ))}
          </Select>
        </Field>
        <fieldset className="flex flex-col gap-1">
          <legend className="text-[0.8125rem] font-semibold text-fg">{t("rights")}</legend>
          <Checkbox checked disabled label={t("cap.read")} wrapperClassName="min-h-10" />
          {allowed.map((cap) => (
            <Checkbox key={cap} checked={caps.has(cap)} label={t(`cap.${cap}`)} wrapperClassName="min-h-10" onCheckedChange={(checked) => toggle(cap, checked === true)} />
          ))}
        </fieldset>
        <Field>
          <FieldLabel>{t("expires")}</FieldLabel>
          <Select value={String(days)} onValueChange={(value) => setDays(Number(value) as (typeof DAYS)[number])}>
            {DAYS.map((value) => (
              <SelectItem key={value} value={String(value)}>
                {t("days", { n: value })}
              </SelectItem>
            ))}
          </Select>
          <FieldDescription>{t("expiresHint")}</FieldDescription>
        </Field>
        {error ? <InlineAlert tone="danger" title={error} /> : null}
        <Button type="submit" className="gap-2 self-start" disabled={pending || !email.trim()}>
          <Icon icon={UserPlus} size={16} />
          {t("send")}
        </Button>
      </form>
      {list.isError ? (
        <InlineAlert tone="warning" title={t("listFailed")} action={<InlineAlertAction onClick={() => void list.refetch()}>{t("retry")}</InlineAlertAction>} />
      ) : null}
      {list.data?.truncated ? <InlineAlert tone="info" title={t("truncated")} /> : null}
      <GuestRows title={t("invitationsTitle")} empty={t("invitationsEmpty")} loading={list.isPending} count={offers.length}>
        {offers.map((offer) => {
          const state = offerState(offer);
          const link = links[offer.id];
          return (
            <li key={offer.id} className="flex flex-col gap-2 rounded-row bg-subtle p-3">
              <span className="text-sm font-semibold text-fg">
                <bdi>{offer.recipientName ?? t("unknownRecipient")}</bdi>
              </span>
              <span className="text-xs text-fg-secondary">
                <bdi>{taskTitle(offer.target)}</bdi> · {rights(offer.capabilities)}
              </span>
              <span className="text-xs text-fg-secondary">
                {t(`state.${state}`)}
                {state === "PENDING" ? ` · ${t("answerBy", { when: format.dateTime(offer.expiresAt) })}` : ""} · {t("accessUntil", { when: format.dateTime(offer.grantExpiresAt) })}
              </span>
              {link && state === "PENDING" ? (
                <div className="flex flex-col gap-1">
                  <p className="text-xs font-medium text-fg-secondary">{t("linkHint")}</p>
                  <Button type="button" size="sm" variant="secondary" className="gap-2 self-start" onClick={() => copy(link)}>
                    <Icon icon={Link2} size={14} />
                    {t("copyLink")}
                    <Icon icon={Copy} size={14} />
                  </Button>
                </div>
              ) : state === "PENDING" ? (
                <p className="text-xs font-medium text-fg-secondary">{t("linkGone")}</p>
              ) : null}
              {state === "PENDING" ? (
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="ghost" className="text-danger-text" onClick={() => void revokeOffer(offer)}>
                    {t("revokeInvitation")}
                  </Button>
                </div>
              ) : null}
            </li>
          );
        })}
      </GuestRows>
      <GuestRows title={t("grantsTitle")} empty={t("grantsEmpty")} loading={list.isPending} count={grants.length}>
        {grants.map((grant) => (
          <li key={grant.id} className="flex flex-col gap-2 rounded-row bg-subtle p-3">
            <span className="text-sm font-semibold text-fg">
              <bdi>{grant.recipientName ?? t("unknownRecipient")}</bdi>
            </span>
            <span className="text-xs text-fg-secondary">
              <bdi>{taskTitle(grant.target)}</bdi> · {rights(grant.capabilities)}
            </span>
            <span className="text-xs text-fg-secondary">
              {t(`grantState.${grant.status}`)} · {grant.status === "ACTIVE" ? t("accessUntil", { when: format.dateTime(grant.expiresAt) }) : t("endedOn", { when: format.dateTime(grant.status === "REVOKED" && grant.revokedAt ? grant.revokedAt : grant.expiresAt) })}
            </span>
            {grant.status === "ACTIVE" ? (
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="ghost" className="text-danger-text" onClick={() => void revokeGrant(grant)}>
                  {t("revokeAccess")}
                </Button>
              </div>
            ) : null}
          </li>
        ))}
      </GuestRows>
    </section>
  );
}

function GuestRows({ title, empty, loading, count, children }: { title: string; empty: string; loading: boolean; count: number; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-[0.8125rem] font-bold text-fg">{title}</h3>
      {loading ? (
        <p className="text-xs font-medium text-fg-secondary" aria-busy="true">
          …
        </p>
      ) : count === 0 ? (
        <p className="text-xs font-medium text-fg-secondary">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label={title}>
          {children}
        </ul>
      )}
    </div>
  );
}
