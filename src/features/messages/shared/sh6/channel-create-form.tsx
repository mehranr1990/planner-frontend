"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import type { MsgSource } from "@/data/messaging-domain";
import { newClientOpId } from "@/data/messaging-queries";
import { useSh6CreateChannel, useSh6Workspace } from "@/data/shared/sh6-queries";
import type { Sh6Source } from "@/data/shared/sh6";
import { channelsHref } from "../../paths";
import { SourceChip } from "../../visuals";
import { RosterPicker } from "./roster-picker";
import { sh6ErrorKey } from "./sh6-error";

const MAX_INVITED = 49;

/*
 * P08 SH-6 · channel-new sheet body for the live API (Project / Team / Company).
 * Initial roster = workspace roster actor ids (never account ids). Everyone chosen
 * is invited and joins after accepting. The create hint comes from access/me; the server decides.
 */
export function Sh6ChannelCreateForm({ source, onDone }: { source: MsgSource & { kind: Sh6Source["kind"]; workspaceId: string }; onDone: () => void }) {
  const t = useTranslations("SharedSh6.create");
  const tErr = useTranslations("SharedSh6.errors");
  const router = useRouter();
  const target: Sh6Source = { kind: source.kind, workspaceId: source.workspaceId };
  const workspace = useSh6Workspace(target);
  const create = useSh6CreateChannel();
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [opId] = useState(newClientOpId);

  if (workspace.isPending)
    return (
      <p role="status" className="text-sm text-fg-secondary">
        {t("rosterLoading")}
      </p>
    );
  if (workspace.isError)
    return (
      <div role="alert" className="flex flex-col gap-3 rounded-2xl bg-subtle p-4 text-sm">
        <p>{tErr(sh6ErrorKey(workspace.error))}</p>
        <Button type="button" size="sm" variant="outline" onClick={() => void workspace.refetch()}>
          {t("retry")}
        </Button>
      </div>
    );
  if (!workspace.data.canCreate) return <p className="rounded-2xl bg-subtle p-4 text-sm text-fg-secondary">{t("notAllowed")}</p>;
  const { roster } = workspace.data;

  return (
    <form
      method="post"
      className="flex flex-col gap-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (create.isPending || !name.trim()) return;
        try {
          const made = await create.mutateAsync({ source: target, title: name, actorIds: picked, clientOpId: opId });
          toast({ title: t("created", { count: made.invited }) });
          onDone();
          router.push(channelsHref(source, made.id));
        } catch (error) {
          toast({ title: tErr(sh6ErrorKey(error)), tone: "danger" });
        }
      }}
    >
      <div className="flex items-center gap-2 text-sm text-fg-secondary">
        {t("workspace")} <SourceChip source={source} />
      </div>
      <Field>
        <FieldLabel>{t("name")}</FieldLabel>
        <Input value={name} onChange={(event) => setName(event.target.value)} startAdornment={<span aria-hidden>#</span>} maxLength={40} required />
      </Field>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-bold">{t("rosterLegend", { workspace: source.name })}</legend>
        <p className="text-xs text-fg-secondary">{t("rosterHint")}</p>
        {roster.length === 0 ? <p className="text-sm text-fg-secondary">{t("rosterEmpty")}</p> : <RosterPicker people={roster} picked={picked} onChange={setPicked} disabled={create.isPending} />}
        <p className="text-xs text-fg-secondary" aria-live="polite">
          {t("selected", { count: picked.length })}
          {picked.length >= MAX_INVITED ? ` · ${t("limit")}` : ""}
        </p>
      </fieldset>
      <div className="sheet-actions">
        <Button type="submit" className="w-full" disabled={!name.trim() || picked.length > MAX_INVITED} loading={create.isPending}>
          {t("submit")}
        </Button>
      </div>
    </form>
  );
}
