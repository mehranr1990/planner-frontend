"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectItem } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { useResourceAssetTag, useResourceTypeRows, useRetireResource, useSetRoomProfile, useUpdateResource } from "@/data/company-resource-queries";
import type { ResourceRow } from "@/data/company-resource-repo";
import { useCompany } from "../company-gate";
import { AllocationsPanel, CustodyPanel, MaintenancePanel } from "./resource-panels";
import { useResourceError } from "./resource-support";

/*
 * P06-C · One resource: its bookings, custody and maintenance (managers), plus the edit, make-room and retire dialogs.
 */

type Tab = "bookings" | "custody" | "maintenance";

export function ResourceDetailDialog({ resource, onClose }: { resource: ResourceRow; onClose: () => void }) {
  const t = useTranslations("CompanyResourceFlow.detail");
  const [tab, setTab] = useState<Tab>("bookings");
  const equipment = resource.room === null && resource.canManage;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={resource.title} description={resource.room ? t("room") : t("equipment")} size="lg">
        {resource.state === "retired" ? <InlineAlert tone="info" title={t("retired")} /> : null}
        {equipment ? (
          <Segmented<Tab>
            label={t("tabs.label")}
            value={tab}
            onValueChange={setTab}
            options={[
              { value: "bookings", label: t("tabs.bookings") },
              { value: "custody", label: t("tabs.custody") },
              { value: "maintenance", label: t("tabs.maintenance") },
            ]}
          />
        ) : null}
        {tab === "bookings" || !equipment ? <AllocationsPanel resource={resource} /> : null}
        {tab === "custody" && equipment ? <CustodyPanel resource={resource} /> : null}
        {tab === "maintenance" && equipment ? <MaintenancePanel resource={resource} /> : null}
      </DialogContent>
    </Dialog>
  );
}

export function EditResourceDialog({ resource, onClose }: { resource: ResourceRow; onClose: () => void }) {
  const t = useTranslations("CompanyResourceFlow.edit");
  const { company } = useCompany();
  const fail = useResourceError();
  const tag = useResourceAssetTag(company.id, resource.departmentId, resource.id);
  const types = useResourceTypeRows(company.id);
  const update = useUpdateResource(company.id);
  const [title, setTitle] = useState(resource.title);
  const [description, setDescription] = useState(resource.description ?? "");
  const [typeId, setTypeId] = useState<string | null>(null);
  const [assetTag, setAssetTag] = useState<string | null>(null);
  const options = (types.data ?? []).filter((row) => row.departmentId === resource.departmentId);
  const effectiveType = typeId ?? resource.typeId ?? "";
  const effectiveTag = assetTag ?? tag.data ?? "";
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("title")} description={t("description")}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!title.trim()) return;
            update.mutate(
              {
                departmentId: resource.departmentId,
                resourceId: resource.id,
                patch: {
                  title,
                  description,
                  ...(typeId !== null ? { typeId } : {}),
                  ...(assetTag !== null && tag.isSuccess ? { assetTag } : {}),
                },
              },
              { onSuccess: () => { toast({ title: t("saved") }); onClose(); } },
            );
          }}
        >
          <Field invalid={!title.trim()}>
            <FieldLabel>{t("name")}</FieldLabel>
            <Input dir="auto" maxLength={300} value={title} onChange={(event) => setTitle(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel>{t("descriptionLabel")}</FieldLabel>
            <Textarea dir="auto" maxLength={10000} value={description} onChange={(event) => setDescription(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel>{t("tag")}</FieldLabel>
            <Input dir="ltr" maxLength={100} disabled={!tag.isSuccess} value={effectiveTag} onChange={(event) => setAssetTag(event.target.value)} />
            <FieldDescription>{tag.isError ? t("tagFailed") : t("tagHint")}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel>{t("type")}</FieldLabel>
            <Select value={effectiveType} onValueChange={setTypeId} disabled={!options.length} placeholder={t("noType")}>
              {options.map((row) => (
                <SelectItem key={row.id} value={row.id}>
                  {row.title}
                </SelectItem>
              ))}
            </Select>
            <FieldDescription>{t("typeHint")}</FieldDescription>
          </Field>
          {update.isError ? <InlineAlert tone="danger" title={fail(update.error)} /> : null}
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" loading={update.isPending} disabled={!title.trim()}>
              {t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Seats and floor of a room (a resource with a room profile is bookable as a room). Nothing is inferred when left empty. */
export function RoomProfileDialog({ resource, onClose }: { resource: ResourceRow; onClose: () => void }) {
  const t = useTranslations("CompanyResourceFlow.roomProfile");
  const { company } = useCompany();
  const fail = useResourceError();
  const save = useSetRoomProfile(company.id);
  const [seats, setSeats] = useState(resource.room?.seats?.toString() ?? "");
  const [floor, setFloor] = useState(resource.room?.floor ?? "");
  const count = seats.trim() ? Number(seats) : null;
  const invalid = count !== null && (!Number.isInteger(count) || count < 1 || count > 100000);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={resource.room ? t("titleEdit") : t("titleMake")} description={resource.room ? t("bodyEdit") : t("bodyMake")}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (invalid) return;
            save.mutate({ departmentId: resource.departmentId, resourceId: resource.id, seats: count, floor: floor.trim() || null }, { onSuccess: () => { toast({ title: t("saved") }); onClose(); } });
          }}
        >
          <Field invalid={invalid}>
            <FieldLabel>{t("seats")}</FieldLabel>
            <Input type="number" inputMode="numeric" min={1} max={100000} dir="ltr" value={seats} onChange={(event) => setSeats(event.target.value)} />
            <FieldDescription>{invalid ? t("seatsInvalid") : t("unknownHint")}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel>{t("floor")}</FieldLabel>
            <Input dir="auto" maxLength={60} value={floor} onChange={(event) => setFloor(event.target.value)} />
          </Field>
          {!resource.room ? <InlineAlert tone="info" title={t("noCustody")} /> : null}
          {save.isError ? <InlineAlert tone="danger" title={fail(save.error)} /> : null}
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" loading={save.isPending} disabled={invalid}>
              {t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RetireResourceDialog({ resource, onClose }: { resource: ResourceRow; onClose: () => void }) {
  const t = useTranslations("CompanyResourceFlow.retire");
  const { company } = useCompany();
  const fail = useResourceError();
  const retire = useRetireResource(company.id);
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (open) return;
        retire.reset();
        onClose();
      }}
      title={t("title", { name: resource.title })}
      description={t("body")}
      confirmLabel={t("confirm")}
      tone="destructive"
      error={retire.isError ? fail(retire.error) : undefined}
      onConfirm={() =>
        retire.mutateAsync({ departmentId: resource.departmentId, resourceId: resource.id }).then(() => {
          toast({ title: t("done") });
          onClose();
        })
      }
    />
  );
}
