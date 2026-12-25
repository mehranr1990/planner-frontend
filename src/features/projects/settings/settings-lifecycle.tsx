"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { use, useId, useState } from "react";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { useSettingsActions } from "@/data/project-queries";
import { useRepositories } from "@/data/provider";
import { RepositoryError } from "@/data/repositories";
import { useAnnounceDeletion } from "@/features/recovery/use-announce-deletion";
import { ProjectsLocalModeContext, useProject } from "../project-gate";
import { SettingRow, useSettingsError } from "./settings-shared";

/*
 * PJ-14 › Lifecycle: Archive / Restore (Admin+), Delete (Owner: type the
 * project name + password). Others then see the SH-02 states. No Save as
 * template (GD-12) and no ownership transfer (GD-03, FND-8): the Owner stays
 * the Owner; the Backend contracts are kept unchanged.
 */

export function LifecycleTab() {
  const t = useTranslations("ProjectSettings");
  const local = use(ProjectsLocalModeContext);
  const announce = useAnnounceDeletion();
  const router = useRouter();
  const { guestAccess } = useRepositories();
  const { project, capabilities } = useProject();
  const actions = useSettingsActions(project.id);
  const onError = useSettingsError();
  const [deleting, setDeleting] = useState(false);
  const archived = project.lifecycle === "archived";

  // FND-3: a guest's own exit (leave-collaboration); owners and members never see it.
  if (project.role === "guest")
    return (
      <div className="flex flex-col gap-2">
        <SettingRow danger title={t("lifecycle.leaveGuest")} hint={t("lifecycle.leaveGuestHint")}>
          <ConfirmDialog
            tone="destructive"
            title={t("lifecycle.leaveGuestTitle", { name: project.name })}
            description={t("lifecycle.leaveGuestBody")}
            confirmLabel={t("lifecycle.leaveGuestAction")}
            onConfirm={() =>
              guestAccess.leave(project.id).then(
                () => {
                  toast({ title: t("lifecycle.leftGuest") });
                  router.replace("/projects");
                },
                (cause: unknown) => {
                  toast({ title: t("lifecycle.leaveGuestFailed"), tone: "danger" });
                  throw cause;
                },
              )
            }
            trigger={<Button variant="destructive">{t("lifecycle.leaveGuestAction")}</Button>}
          />
        </SettingRow>
      </div>
    );

  const nothing = !(archived && capabilities.restore) && !capabilities.archiveProject && !capabilities.ownProject;
  return (
    <div className="flex flex-col gap-2">
      {nothing ? <p className="text-sm text-fg-secondary">{t("readOnly")}</p> : null}
      {archived && capabilities.restore ? (
        <SettingRow title={t("lifecycle.restore")}>
          <Button variant="secondary" className="bg-surface" onClick={() => actions.restore.mutate(undefined, { onError })}>
            {t("lifecycle.restoreAction")}
          </Button>
        </SettingRow>
      ) : capabilities.archiveProject ? (
        <SettingRow title={t("lifecycle.archive")} hint={t("lifecycle.archiveHint")}>
          <Button
            variant="secondary"
            className="bg-surface"
            onClick={() => actions.archive.mutate(undefined, { onSuccess: () => toast({ title: t("lifecycle.archived") }), onError })}
          >
            {t("lifecycle.archiveAction")}
          </Button>
        </SettingRow>
      ) : null}
      {capabilities.ownProject ? (
        <SettingRow danger title={t("lifecycle.delete")} hint={local ? t("lifecycle.deleteHintLocal") : t("lifecycle.deleteHint")}>
          <Button variant="destructive" onClick={() => setDeleting(true)}>
            {t("lifecycle.deleteAction")}
          </Button>
        </SettingRow>
      ) : null}
      {deleting ? (
        <ReauthDialog
          title={t("lifecycle.deleteTitle", { name: project.name })}
          action={t("lifecycle.delete")}
          destructive
          confirmName={project.name}
          onClose={() => setDeleting(false)}
          onSubmit={(password, name) => {
            // The project leaves every list: land on "Recently deleted" (with the server's recovery deadline) even though this view unmounts.
            return actions.remove.mutateAsync({ name: name ?? "", password }).then(() => announce("PROJECT", project.id, t("lifecycle.deleted")));
          }}
        />
      ) : null}
    </div>
  );
}

/** Reauth (+ optional type-the-name) dialog; shared with TM-14 Team settings. */
export function ReauthDialog({
  title,
  action,
  destructive,
  confirmName,
  scope = "project",
  nameLabel,
  onClose,
  onSubmit,
}: {
  title: string;
  scope?: "project" | "team";
  /** Label of the type-the-name field (default: the project wording). */
  nameLabel?: string;
  action: string;
  destructive?: boolean;
  confirmName?: string;
  onClose: () => void;
  onSubmit: (password: string, name?: string) => Promise<unknown>;
}) {
  const t = useTranslations("ProjectSettings.lifecycle");
  const onError = useSettingsError();
  // On-device Projects have no account password to re-enter: the typed name is the confirmation.
  const local = use(ProjectsLocalModeContext);
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [failed, setFailed] = useState<"reauth" | "name" | null>(null);
  const ids = { name: useId(), password: useId() };
  const nameOk = confirmName === undefined || name.trim() === confirmName;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent title={title} size="sm" data-scope={scope}>
        <form method="post"
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            setFailed(null);
            onSubmit(password, confirmName === undefined ? undefined : name).then(onClose, (error: unknown) => {
              if (error instanceof RepositoryError && error.message === "reauth") setFailed("reauth");
              else if (error instanceof RepositoryError && error.message === "name-mismatch") setFailed("name");
              else onError(error);
            });
          }}
        >
          {confirmName !== undefined ? (
            <Field invalid={failed === "name"}>
              <FieldLabel htmlFor={ids.name}>{nameLabel ?? t("typeName")}</FieldLabel>
              <Input id={ids.name} dir="auto" value={name} onChange={(event) => setName(event.target.value)} />
              {failed === "name" ? <FieldError>{t("nameMismatch")}</FieldError> : null}
            </Field>
          ) : null}
          {local ? null : (
          <Field invalid={failed === "reauth"}>
            <FieldLabel htmlFor={ids.password}>{t("password")}</FieldLabel>
            <Input id={ids.password} type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
            {failed === "reauth" ? <FieldError>{t("reauthFailed")}</FieldError> : null}
          </Field>
          )}
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" variant={destructive ? "destructive" : "primary"} disabled={(!local && !password) || !nameOk}>
              {action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
