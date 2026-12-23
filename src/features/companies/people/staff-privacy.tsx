"use client";

import { Eraser, EyeOff, Mail, UserPlus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { newIdempotencyKey } from "@/api/client";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import type { WorkProfile } from "@/data/company-domain";
import { STAFF_POSITION_MAX, type OwnStaffProfile } from "@/data/company-staff-privacy-repo";
import {
  useCreateStaffProfile,
  useEraseStaffProfile,
  useOwnStaffProfiles,
  useSetWorkContact,
  useStaffPrivacyAvailable,
  useStaffProfileTargets,
} from "@/data/company-staff-privacy-queries";
import { useCompany, useCompanyWritable } from "../company-gate";
import { PrivacyErrorNote, usePrivacyErrorText } from "../file/privacy-ui";

/*
 * P06-D · The work-profile card's live-only privacy controls. All of them are absent in the demo store (nothing is
 * fabricated) and every one is decided again by the server:
 * - Create work profile: a manager (the card's editWorkProfile capability) for a person who has none yet, in a context
 *   where the caller manages and the person holds a seat.
 * - Work e-mail shown / hidden and Erase my work profile: the person's OWN profile only (the server refuses anyone else).
 */
export function StaffPrivacySection({ person, own }: { person: WorkProfile; own: boolean }) {
  const available = useStaffPrivacyAvailable();
  const { capabilities } = useCompany();
  const writable = useCompanyWritable();
  if (!available || person.limited || !writable) return null;
  const canCreate = capabilities.editWorkProfile && person.hasProfile === false;
  if (!own && !canCreate) return null;
  return (
    <>
      {canCreate ? <CreateProfileRow person={person} /> : null}
      {own ? <OwnProfileRows /> : null}
    </>
  );
}

function CreateProfileRow({ person }: { person: WorkProfile }) {
  const t = useTranslations("CompanyStaffPrivacy.create");
  const { company } = useCompany();
  const targets = useStaffProfileTargets(company.id, person.id, true);
  const [open, setOpen] = useState(false);
  // Hidden until the server-backed read says a context exists; a failed read is said, never an empty offer.
  if (targets.isError) return <PrivacyErrorNote error={targets.error} />;
  if (!targets.data?.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-row bg-subtle px-3 py-2.5">
      <Icon icon={UserPlus} size={16} className="shrink-0 text-fg-secondary" />
      <div className="flex min-w-0 flex-1 basis-40 flex-col">
        <span className="text-xs font-bold text-fg">{t("none")}</span>
        <span className="text-xs text-fg-secondary">{t("hint")}</span>
      </div>
      <Button size="sm" variant="secondary" className="bg-surface" onClick={() => setOpen(true)}>
        {t("button")}
      </Button>
      {open ? <CreateProfileDialog person={person} targets={targets.data} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

function CreateProfileDialog({ person, targets, onClose }: { person: WorkProfile; targets: { departmentId: string | null; contextName: string }[]; onClose: () => void }) {
  const t = useTranslations("CompanyStaffPrivacy.create");
  const { company } = useCompany();
  const [contextKey, setContextKey] = useState(targets[0]!.departmentId ?? "");
  const [position, setPosition] = useState("");
  const [workStatus, setWorkStatus] = useState<"ACTIVE" | "INACTIVE">("ACTIVE");
  const create = useCreateStaffProfile(company.id);
  // One id per distinct request: a retry of the same input replays the same call.
  const held = useRef<{ fingerprint: string; id: string } | null>(null);
  const actionId = (fingerprint: string) => {
    if (!held.current || held.current.fingerprint !== fingerprint) held.current = { fingerprint, id: newIdempotencyKey() };
    return held.current.id;
  };
  const target = targets.find((entry) => (entry.departmentId ?? "") === contextKey) ?? targets[0]!;
  return (
    <Dialog open onOpenChange={(value) => (value ? undefined : onClose())}>
      <DialogContent title={t("title", { name: person.name })} description={t("description")}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const input = { personId: person.id, departmentId: target.departmentId, position: position.trim() || null, workStatus };
            create.mutate(
              { ...input, actionId: actionId(JSON.stringify(input)) },
              {
                onSuccess: () => {
                  toast({ title: t("created") });
                  onClose();
                },
              },
            );
          }}
        >
          {targets.length > 1 ? (
            <Field>
              <FieldLabel>{t("context")}</FieldLabel>
              <Select value={contextKey} onValueChange={setContextKey}>
                {targets.map((entry) => (
                  <SelectItem key={entry.departmentId ?? "root"} value={entry.departmentId ?? ""}>
                    {entry.contextName}
                  </SelectItem>
                ))}
              </Select>
            </Field>
          ) : (
            <p className="text-xs font-semibold text-fg-secondary">{t("inContext", { context: target.contextName })}</p>
          )}
          <Field>
            <FieldLabel>{t("position")}</FieldLabel>
            <Input dir="auto" maxLength={STAFF_POSITION_MAX} value={position} onChange={(event) => setPosition(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel>{t("status")}</FieldLabel>
            <Select value={workStatus} onValueChange={(value) => setWorkStatus(value as "ACTIVE" | "INACTIVE")}>
              <SelectItem value="ACTIVE">{t("active")}</SelectItem>
              <SelectItem value="INACTIVE">{t("inactive")}</SelectItem>
            </Select>
          </Field>
          <PrivacyErrorNote error={create.error} />
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={create.isPending}>
              {t("submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function OwnProfileRows() {
  const { company } = useCompany();
  const own = useOwnStaffProfiles(company.id, true);
  if (own.isError) return <PrivacyErrorNote error={own.error} />;
  const profiles = own.data ?? [];
  return (
    <>
      {profiles.map((profile) => (
        <OwnProfileRow key={profile.profileId} profile={profile} named={profiles.length > 1} />
      ))}
    </>
  );
}

function OwnProfileRow({ profile, named }: { profile: OwnStaffProfile; named: boolean }) {
  const t = useTranslations("CompanyStaffPrivacy");
  const { company } = useCompany();
  const contact = useSetWorkContact(company.id);
  const erase = useEraseStaffProfile(company.id);
  const errorText = usePrivacyErrorText();
  if (profile.redacted) {
    return (
      <p className="rounded-row bg-subtle px-3 py-2.5 text-xs font-semibold text-fg-secondary">
        {named ? `${profile.contextName} · ` : ""}
        {t("erase.erased")}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2 rounded-row bg-subtle px-3 py-2.5">
      {named ? <span className="text-xs font-bold text-fg">{profile.contextName}</span> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Icon icon={profile.published ? Mail : EyeOff} size={16} className="shrink-0 text-fg-secondary" />
        <div className="flex min-w-0 flex-1 basis-40 flex-col">
          <span className="text-xs font-bold text-fg">{profile.published ? t("contact.shown") : t("contact.hidden")}</span>
          <span className="text-xs text-fg-secondary">{t("contact.hint")}</span>
        </div>
        <Button
          size="sm"
          variant="secondary"
          className="bg-surface"
          disabled={contact.isPending}
          onClick={() =>
            contact.mutate(
              { profile, published: !profile.published },
              { onSuccess: () => toast({ title: t(profile.published ? "contact.hiddenDone" : "contact.shownDone") }) },
            )
          }
        >
          {profile.published ? t("contact.hide") : t("contact.show")}
        </Button>
      </div>
      <PrivacyErrorNote error={contact.error} />
      <div className="flex flex-wrap items-center gap-3">
        <Icon icon={Eraser} size={16} className="shrink-0 text-fg-secondary" />
        <span className="min-w-0 flex-1 basis-40 text-xs text-fg-secondary">{t("erase.hint")}</span>
        <ConfirmDialog
          title={t("erase.title")}
          description={
            <span className="flex flex-col gap-2">
              <span>{t("erase.body")}</span>
              {/* The dialog description renders inside a <p>: spans with list roles, never <ul>/<li>. */}
              <span role="list" className="block ps-5">
                <span role="listitem" className="list-item list-disc">{t("erase.clears")}</span>
                <span role="listitem" className="list-item list-disc">{t("erase.status")}</span>
                <span role="listitem" className="list-item list-disc">{t("erase.kept")}</span>
              </span>
              <span className="font-semibold">{t("erase.final")}</span>
            </span>
          }
          confirmLabel={t("erase.confirm")}
          tone="destructive"
          icon={Eraser}
          error={errorText(erase.error)}
          onOpenChange={(open) => (open ? erase.reset() : undefined)}
          onConfirm={() => erase.mutateAsync(profile).then(() => toast({ title: t("erase.done") }))}
          trigger={
            <Button size="sm" variant="secondary" className="bg-surface">
              {t("erase.button")}
            </Button>
          }
        />
      </div>
    </div>
  );
}
