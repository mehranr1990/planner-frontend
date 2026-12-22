"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { useCompanyMutation } from "@/data/company-queries";
import { useResourceTypeRows } from "@/data/company-resource-queries";
import { RepositoryError } from "@/data/repositories";
import { useCompany } from "../company-gate";
import { useResourceError } from "./resource-support";
import { useManageableContexts } from "./resource-types-dialog";

/*
 * P06-C · Add a resource: name, asset tag, type (of the chosen context) and, when it is a room, seats and floor. The
 * resource is created first (with its type and tag, as the existing adapter does); the description and the room profile
 * follow as separate calls, and a failure of those says exactly what was saved. Nothing is replayed.
 */
export function AddResourceDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations("CompanyResourceFlow.add");
  const { company } = useCompany();
  const fail = useResourceError();
  const contexts = useManageableContexts();
  const [pickedContext, setPickedContext] = useState("");
  const context = contexts.find((entry) => (entry.id ?? "root") === pickedContext) ?? contexts[0];
  const types = useResourceTypeRows(company.id);
  const options = (types.data ?? []).filter((row) => context && row.departmentId === context.id);
  const [pickedType, setPickedType] = useState<string | null>(null);
  const typeId = pickedType !== null && options.some((row) => row.id === pickedType) ? pickedType : (options[0]?.id ?? null);
  const [name, setName] = useState("");
  const [tag, setTag] = useState("");
  const [description, setDescription] = useState("");
  const [room, setRoom] = useState(false);
  const [seats, setSeats] = useState("");
  const [floor, setFloor] = useState("");
  const [newType, setNewType] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const createType = useCompanyMutation(company.id, (repo, id, vars: { departmentId: string | null; title: string }) => repo.createResourceType(id, vars.departmentId, vars.title));
  const create = useCompanyMutation(company.id, async (repo, id, vars: { departmentId: string | null; name: string; tag: string; typeId: string; description: string; room: { seats: number | null; floor: string | null } | null }) => {
    const created = await repo.addResource(id, { name: vars.name, tag: vars.tag, typeId: vars.typeId, departmentId: vars.departmentId });
    try {
      if (vars.description.trim()) await repo.updateResourceRow!(id, vars.departmentId, created.id, { description: vars.description });
      if (vars.room) await repo.setRoomProfile!(id, vars.departmentId, created.id, vars.room);
    } catch (failure) {
      throw new RepositoryError("partial", failure instanceof RepositoryError ? failure.message : "changed");
    }
    return created;
  });
  const count = seats.trim() ? Number(seats) : null;
  const seatsInvalid = room && count !== null && (!Number.isInteger(count) || count < 1 || count > 100000);
  const saveType = () => {
    if (!newType?.trim() || !context) return;
    createType.mutate({ departmentId: context.id, title: newType.trim() }, { onSuccess: (created) => { setPickedType(created.id); setNewType(null); } });
  };
  if (!context) {
    return (
      <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
        <DialogContent title={t("title")}>
          <InlineAlert tone="info" title={t("noContext")} />
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("title")} description={t("description")}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            setError(null);
            if (!name.trim() || !tag.trim() || !typeId || seatsInvalid) return;
            create.mutate(
              { departmentId: context.id, name, tag, typeId, description, room: room ? { seats: count, floor: floor.trim() || null } : null },
              {
                onSuccess: () => { toast({ title: t("added") }); onClose(); },
                onError: (failure) => setError(failure),
              },
            );
          }}
        >
          {contexts.length > 1 ? (
            <Field>
              <FieldLabel>{t("context")}</FieldLabel>
              <Select value={pickedContext || (context.id ?? "root")} onValueChange={(value) => { setPickedContext(value); setPickedType(null); }}>
                {contexts.map((entry) => (
                  <SelectItem key={entry.id ?? "root"} value={entry.id ?? "root"}>
                    {entry.name}
                  </SelectItem>
                ))}
              </Select>
            </Field>
          ) : null}
          <Field invalid={touched && !name.trim()}>
            <FieldLabel>{t("name")}</FieldLabel>
            <Input dir="auto" autoFocus maxLength={300} value={name} onChange={(event) => setName(event.target.value)} />
            {touched && !name.trim() ? <FieldError>{t("nameRequired")}</FieldError> : null}
          </Field>
          <div className="grid grid-cols-2 gap-x-3 gap-y-4">
            <Field invalid={touched && !tag.trim()}>
              <FieldLabel>{t("tag")}</FieldLabel>
              <Input dir="ltr" maxLength={100} value={tag} onChange={(event) => setTag(event.target.value)} />
              {touched && !tag.trim() ? <FieldError>{t("tagRequired")}</FieldError> : null}
            </Field>
            <Field>
              <FieldLabel>{t("type")}</FieldLabel>
              <Select value={typeId ?? ""} onValueChange={setPickedType} disabled={!options.length}>
                {options.map((row) => (
                  <SelectItem key={row.id} value={row.id}>
                    {row.title}
                  </SelectItem>
                ))}
              </Select>
              {types.isError ? <FieldError>{t("typesFailed")}</FieldError> : null}
            </Field>
          </div>
          {newType !== null || (types.isSuccess && !options.length) ? (
            <Field>
              <FieldLabel>{t("newTypeLabel")}</FieldLabel>
              <div className="flex gap-2">
                <Input dir="auto" maxLength={300} className="min-w-0 flex-1" value={newType ?? ""} onChange={(event) => setNewType(event.target.value)} />
                <Button type="button" variant="secondary" loading={createType.isPending} disabled={!newType?.trim()} onClick={saveType}>
                  {t("addType")}
                </Button>
              </div>
              <FieldDescription>{t("typeNeedsPath")}</FieldDescription>
              {createType.isError ? <FieldError>{t("typeFailed")}</FieldError> : null}
            </Field>
          ) : types.isSuccess ? (
            <Button type="button" size="sm" variant="ghost" className="self-start" onClick={() => setNewType("")}>
              {t("newType")}
            </Button>
          ) : null}
          <Field>
            <FieldLabel>{t("descriptionLabel")}</FieldLabel>
            <Textarea dir="auto" maxLength={10000} value={description} onChange={(event) => setDescription(event.target.value)} />
          </Field>
          <Checkbox label={t("isRoom")} description={t("isRoomHint")} checked={room} onCheckedChange={(on) => setRoom(on === true)} />
          {room ? (
            <div className="grid grid-cols-2 gap-x-3 gap-y-4">
              <Field invalid={seatsInvalid}>
                <FieldLabel>{t("seats")}</FieldLabel>
                <Input type="number" inputMode="numeric" min={1} max={100000} dir="ltr" value={seats} onChange={(event) => setSeats(event.target.value)} />
                {seatsInvalid ? <FieldError>{t("seatsInvalid")}</FieldError> : null}
              </Field>
              <Field>
                <FieldLabel>{t("floor")}</FieldLabel>
                <Input dir="auto" maxLength={60} value={floor} onChange={(event) => setFloor(event.target.value)} />
              </Field>
            </div>
          ) : null}
          {error ? <InlineAlert tone="danger" title={fail(error)} /> : null}
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" loading={create.isPending} disabled={!typeId}>
              {t("submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
