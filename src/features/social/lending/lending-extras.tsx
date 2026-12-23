"use client";

import { Archive, MoreHorizontal, Pencil } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectItem } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import type { LostFoundPost, Thing, ThingAudience } from "@/data/social-domain";
import { useSocialDirectory, useSocialMutation } from "@/data/social-queries";
import { SocialError } from "@/data/social-repositories";
import { useSocialFormat } from "../format";
import { useSocialErrorText } from "../use-social";
import { useLoanHistory, usePostMatches } from "./lending-hooks";

/*
 * SOC-3 live controls (Lending + Lost & Found). The server decides access:
 * a refusal is shown as "not shared", never as an empty list, and never
 * reveals another person's private thing or contact details.
 */

const isRefusal = (error: unknown) => error instanceof SocialError && (error.code === "not-found" || error.code === "forbidden");

function AudienceFields({ audience, onAudience, groupId, onGroup }: { audience: ThingAudience; onAudience: (a: ThingAudience) => void; groupId: string | null; onGroup: (id: string | null) => void }) {
  const t = useTranslations("SocialLendingFlow.audience");
  const directory = useSocialDirectory();
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1.5 text-sm font-bold text-fg">{t("label")}</legend>
      <RadioGroup value={audience} onValueChange={(v) => onAudience(v as ThingAudience)} aria-label={t("label")}>
        {(["private", "connections", "group"] as const).map((a) => (
          <RadioGroupItem key={a} value={a} label={t(a)} />
        ))}
      </RadioGroup>
      {audience === "group" ? (
        <Field>
          <FieldLabel>{t("groupPick")}</FieldLabel>
          <Select value={groupId ?? undefined} onValueChange={onGroup} placeholder={t("groupPlaceholder")}>
            {(directory.data?.groups ?? []).map((g) => (
              <SelectItem key={g.id} value={g.id}>{g.name}</SelectItem>
            ))}
          </Select>
        </Field>
      ) : null}
    </fieldset>
  );
}

/** Add a thing with an explicit audience (live). `groupId` pre-selects a Group audience (group screen). */
export function ThingCreateDialog({ groupId = null, onClose }: { groupId?: string | null; onClose: () => void }) {
  const t = useTranslations("SocialLendingFlow");
  const tc = useTranslations("Social.common");
  const errorText = useSocialErrorText();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [audience, setAudience] = useState<ThingAudience>(groupId ? "group" : "private");
  const [group, setGroup] = useState<string | null>(groupId);
  const [touched, setTouched] = useState(false);
  const create = useSocialMutation((repo) => repo.lendingServer.createThing({ name, description, audience, groupId: audience === "group" ? group : null }));
  const ready = Boolean(name.trim()) && (audience !== "group" || Boolean(group));
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("create.title")}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (!ready || create.isPending) return;
            create.mutate(undefined, { onSuccess: () => { toast({ title: t("create.done"), tone: "success" }); onClose(); } });
          }}
        >
          <Field invalid={touched && !name.trim()}>
            <FieldLabel>{t("create.name")}</FieldLabel>
            <Input dir="auto" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field>
            <FieldLabel>{t("create.description")}</FieldLabel>
            <Textarea dir="auto" maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
            <FieldDescription>{t("create.descriptionHint")}</FieldDescription>
          </Field>
          <AudienceFields audience={audience} onAudience={setAudience} groupId={group} onGroup={setGroup} />
          {create.isError ? <InlineAlert tone="danger" title={errorText(create.error)} /> : null}
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose}>{tc("cancel")}</Button>
            <Button type="submit" disabled={!ready || create.isPending}>{t("create.submit")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ThingEditDialog({ thing, onClose }: { thing: Thing; onClose: () => void }) {
  const t = useTranslations("SocialLendingFlow");
  const tc = useTranslations("Social.common");
  const errorText = useSocialErrorText();
  const [name, setName] = useState(thing.name);
  const [description, setDescription] = useState(thing.notes);
  const [audience, setAudience] = useState<ThingAudience>(thing.audience ?? "private");
  const currentGroup = thing.sharedWith[0]?.id ?? null;
  const [group, setGroup] = useState<string | null>(currentGroup);
  const save = useSocialMutation(async (repo) => {
    if (name.trim() !== thing.name || description.trim() !== thing.notes) await repo.lendingServer.editThing(thing.id, { name, description });
    if (audience !== thing.audience || (audience === "group" && group !== currentGroup)) await repo.lendingServer.setThingAudience(thing.id, audience, audience === "group" ? group : null);
  });
  const ready = Boolean(name.trim()) && (audience !== "group" || Boolean(group));
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("edit.title")}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!ready || save.isPending) return;
            save.mutate(undefined, { onSuccess: () => { toast({ title: t("edit.saved"), tone: "success" }); onClose(); } });
          }}
        >
          <Field invalid={!name.trim()}>
            <FieldLabel>{t("create.name")}</FieldLabel>
            <Input dir="auto" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field>
            <FieldLabel>{t("create.description")}</FieldLabel>
            <Textarea dir="auto" maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <AudienceFields audience={audience} onAudience={setAudience} groupId={group} onGroup={setGroup} />
          {save.isError ? <InlineAlert tone="danger" title={errorText(save.error)} /> : null}
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose}>{tc("cancel")}</Button>
            <Button type="submit" disabled={!ready || save.isPending}>{t("edit.save")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Owner-only "⋯" menu on a live thing: Edit (title / description / audience) and Archive (confirmed). */
export function ThingMenu({ thing }: { thing: Thing }) {
  const t = useTranslations("SocialLendingFlow");
  const errorText = useSocialErrorText();
  const [editing, setEditing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const archive = useSocialMutation((repo) => repo.lendingServer.archiveThing(thing.id));
  if (!thing.mine || thing.audience === undefined) return null;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="ghost" aria-label={t("menu.label", { name: thing.name })}>
            <Icon icon={MoreHorizontal} size={16} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" data-scope="social">
          <DropdownMenuItem icon={Pencil} onSelect={() => setEditing(true)}>{t("menu.edit")}</DropdownMenuItem>
          <DropdownMenuItem icon={Archive} onSelect={() => setArchiving(true)}>{t("menu.archive")}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {editing ? <ThingEditDialog thing={thing} onClose={() => setEditing(false)} /> : null}
      <ConfirmDialog
        open={archiving}
        onOpenChange={(open) => {
          setArchiving(open);
          if (!open) archive.reset();
        }}
        title={t("archive.title")}
        description={t("archive.body")}
        confirmLabel={t("archive.confirm")}
        tone="destructive"
        icon={Archive}
        error={archive.isError ? errorText(archive.error) : undefined}
        onConfirm={() => archive.mutateAsync(undefined).then(() => toast({ title: t("archive.done") }))}
      />
    </>
  );
}

/** Loan "History": the server's authorised event list. A refusal is "not shared", not empty. */
export function LoanHistory({ loanId }: { loanId: string }) {
  const t = useTranslations("SocialLendingFlow.history");
  const format = useSocialFormat();
  const errorText = useSocialErrorText();
  const [open, setOpen] = useState(false);
  const history = useLoanHistory(loanId, open);
  return (
    <div className="flex flex-col gap-2">
      <Button size="sm" variant="ghost" className="self-start" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{t("open")}</Button>
      {open ? (
        history.isPending ? (
          <p className="text-xs text-fg-muted">{t("loading")}</p>
        ) : history.isError ? (
          <p className="text-xs text-fg-secondary">{isRefusal(history.error) ? t("notShared") : errorText(history.error)}</p>
        ) : history.data.length === 0 ? (
          <p className="text-xs text-fg-muted">{t("empty")}</p>
        ) : (
          <ol className="flex flex-col gap-1 rounded-row bg-surface p-2">
            {history.data.map((h) => (
              <li key={h.id} className="flex flex-col text-xs">
                <span>
                  <bdi dir="ltr" className="font-semibold text-fg">{h.action}</bdi> · <bdi>{h.by.name || "—"}</bdi> · {format.relative(h.at)}
                </span>
                {h.note ? <bdi className="text-fg-secondary">{h.note}</bdi> : null}
              </li>
            ))}
          </ol>
        )
      ) : null}
    </div>
  );
}

/** "Possible matches" disclosure on my own open report. */
export function PostMatches({ post }: { post: LostFoundPost }) {
  const t = useTranslations("SocialLendingFlow.matches");
  const format = useSocialFormat();
  const errorText = useSocialErrorText();
  const [open, setOpen] = useState(false);
  const matches = usePostMatches(post.id, open);
  if (!post.mine || post.serverState !== "open") return null;
  return (
    <div className="flex flex-col gap-2">
      <Button size="sm" variant="ghost" className="self-start" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{t("open")}</Button>
      {open ? (
        matches.isPending ? (
          <p className="text-xs text-fg-muted">{t("loading")}</p>
        ) : matches.isError ? (
          <p className="text-xs text-fg-secondary">{isRefusal(matches.error) ? t("notShared") : errorText(matches.error)}</p>
        ) : matches.data.length === 0 ? (
          <p className="text-xs text-fg-muted">{t("empty")}</p>
        ) : (
          <ul className="flex flex-col gap-1.5 rounded-row bg-surface p-2">
            {matches.data.map((m) => (
              <li key={m.id} className="flex flex-col text-xs">
                <span>
                  <span className="font-semibold">{t(m.kind === "missing" ? "lost" : "found")}</span> · <bdi className="font-semibold text-fg">{m.title}</bdi> · <bdi>{m.by.name || "—"}</bdi> · {format.relative(m.at)}
                </span>
                {m.note ? <bdi className="text-fg-secondary">{m.note}</bdi> : null}
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  );
}

/** Group moderator Hide / Unhide (server `settings.manage`); a hidden post is removed for everyone else. */
export function PostModeration({ post }: { post: LostFoundPost }) {
  const t = useTranslations("SocialLendingFlow.moderation");
  const errorText = useSocialErrorText();
  const act = useSocialMutation((repo, action: "hide" | "unhide") => repo.lendingServer.postAct(post.id, action));
  if (post.serverState !== "open" && post.serverState !== "hidden") return null;
  const hidden = post.serverState === "hidden";
  const run = () =>
    act.mutate(hidden ? "unhide" : "hide", {
      onSuccess: () => toast({ title: t(hidden ? "unhideDone" : "hideDone") }),
      onError: (e) => toast({ title: errorText(e), tone: "danger" }),
    });
  return (
    <div className="flex flex-wrap items-center gap-2">
      {hidden ? <span className="rounded-pill bg-warning-soft px-2 text-xs font-semibold text-warning-text">{t("hidden")}</span> : null}
      <Button size="sm" variant="ghost" disabled={act.isPending} onClick={run}>{t(hidden ? "unhide" : "hide")}</Button>
    </div>
  );
}

/** Lost & Found create. `groupId` null = "Post to my connections" (live, no group). */
export function PostDialog({ groupId, onClose }: { groupId: string | null; onClose: () => void }) {
  const t = useTranslations("Social");
  const tf = useTranslations("SocialLendingFlow.post");
  const errorText = useSocialErrorText();
  const [kind, setKind] = useState<"missing" | "found">("missing");
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const post = useSocialMutation((repo) => (groupId ? repo.lostFound.post(groupId, kind, title, note) : repo.lendingServer.postConnections(kind, title, note)));
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={groupId ? t("lending.lostFound.postTitle") : tf("title")} description={groupId ? t("lending.placeHint") : tf("hint")}>
        <form
          method="post"
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!title.trim() || post.isPending) return;
            post.mutate(undefined, {
              onSuccess: () => {
                if (!groupId) toast({ title: tf("posted"), tone: "success" });
                onClose();
              },
            });
          }}
        >
          <RadioGroup value={kind} onValueChange={(value) => setKind(value as "missing" | "found")} aria-label={t("lending.lostFound.kind")}>
            <RadioGroupItem value="missing" label={t("lending.lostFound.missing")} />
            <RadioGroupItem value="found" label={t("lending.lostFound.found")} />
          </RadioGroup>
          <Field>
            <FieldLabel>{t("lending.lostFound.what")}</FieldLabel>
            <Input dir="auto" maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel>{t("lending.lostFound.note")}</FieldLabel>
            <Textarea dir="auto" maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} />
          </Field>
          {post.isError ? <InlineAlert tone="danger" title={errorText(post.error)} /> : null}
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" disabled={!title.trim() || post.isPending}>{t("lending.lostFound.post")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
