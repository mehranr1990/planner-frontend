"use client";

import { Archive, Ellipsis, Plus } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import { AccessLoading } from "@/components/feedback/access-state";
import { EmptyState, ErrorState } from "@/components/feedback/state-views";
import { Button, IconButton } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { PillGroup } from "@/components/ui/pills";
import { Segmented } from "@/components/ui/segmented";
import { getPlannerToday } from "@/data/clock";
import { useResourceRows, useResourceTypeRows, useRoomRows } from "@/data/company-resource-queries";
import type { ResourceRow, RoomRow } from "@/data/company-resource-repo";
import { StatusChip } from "@/design-system/feedback/status-chip";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { DayField } from "@/features/goals/goal-sheet";
import { minutesFromDayStart } from "@/lib/dates/clock-time";
import { cn } from "@/lib/cn";
import { useCompany, useCompanyWritable } from "../company-gate";
import { CompanyPageHeader } from "../company-page-header";
import { useCompanyFormat } from "../format";
import { AddResourceDialog } from "./resource-add-dialog";
import { AvailabilityGrid, UsageReportDialog } from "./resource-capacity-panel";
import { EditResourceDialog, ResourceDetailDialog, RetireResourceDialog, RoomProfileDialog } from "./resource-detail-dialog";
import { RequestDialog, RequestsPanel } from "./resource-requests-panel";
import { ResourceTypesDialog } from "./resource-types-dialog";

/*
 * P06-C · CO-5 Resources (/companies/[id]/resources) over the live contract: equipment, rooms and capacity tabs, plus
 * dialogs for types and approval paths, requests, bookings, custody, maintenance, availability and the usage report.
 * One list per readable context; the opened resource reads its own panels. Owner / Org Admin manage every context and a
 * Dept Manager only their own department; a member may request. The server decides every write and its refusal is
 * explained, never worked around.
 */

type Tab = "equipment" | "rooms" | "capacity";
type Filter = "active" | "retired";
type Dialog =
  | { kind: "add" }
  | { kind: "types" }
  | { kind: "usage" }
  | { kind: "request"; resource: ResourceRow | null }
  | { kind: "open" | "edit" | "room" | "retire"; resource: ResourceRow };

export function LiveResourcesScreen({ capacityHeat }: { capacityHeat: ReactNode }) {
  const t = useTranslations("CompanyResourceFlow");
  const { capabilities } = useCompany();
  const writable = useCompanyWritable();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const raw = params.get("tab");
  // Capacity: the heat table is for Owner / Org Admin; every participant keeps their own availability there.
  const capacityTab = capabilities.seeCapacity || capabilities.manageResources || capabilities.requestResource;
  const tab: Tab = raw === "rooms" || (raw === "capacity" && capacityTab) ? raw : "equipment";
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const close = () => setDialog(null);

  const setTab = (next: Tab) => {
    const search = new URLSearchParams(params.toString());
    search.set("tab", next);
    router.replace(`${pathname}?${search.toString()}`, { scroll: false });
  };
  const canRequest = writable && capabilities.requestResource;

  return (
    <>
      <CompanyPageHeader
        module="resources"
        title={t("title")}
        scope
        actions={
          <>
            <Segmented<Tab>
              label={t("tabs.label")}
              value={tab}
              onValueChange={setTab}
              options={[
                { value: "equipment", label: t("tabs.equipment") },
                { value: "rooms", label: t("tabs.rooms") },
                ...(capacityTab ? [{ value: "capacity" as const, label: t("tabs.capacity") }] : []),
              ]}
            />
            {tab === "equipment" && writable && capabilities.manageResources ? (
              <>
                <Button variant="secondary" onClick={() => setDialog({ kind: "types" })}>
                  {t("types.open")}
                </Button>
                <Button className="gap-2" onClick={() => setDialog({ kind: "add" })}>
                  <Icon icon={Plus} size={16} />
                  {t("add.open")}
                </Button>
              </>
            ) : null}
            {tab === "capacity" && capabilities.manageResources ? (
              <Button variant="secondary" onClick={() => setDialog({ kind: "usage" })}>
                {t("usage.open")}
              </Button>
            ) : null}
          </>
        }
      />
      {tab === "equipment" ? <Equipment onDialog={setDialog} canRequest={canRequest} /> : null}
      {tab === "rooms" ? <Rooms onDialog={setDialog} canRequest={canRequest} /> : null}
      {tab === "capacity" ? (
        <div className="flex flex-col gap-4">
          {capabilities.seeCapacity ? capacityHeat : null}
          <AvailabilityGrid />
        </div>
      ) : null}
      {dialog?.kind === "add" ? <AddResourceDialog onClose={close} /> : null}
      {dialog?.kind === "types" ? <ResourceTypesDialog onClose={close} /> : null}
      {dialog?.kind === "usage" ? <UsageReportDialog onClose={close} /> : null}
      {dialog?.kind === "request" ? <RequestDialog initial={dialog.resource} onClose={close} /> : null}
      {dialog?.kind === "open" ? <ResourceDetailDialog resource={dialog.resource} onClose={close} /> : null}
      {dialog?.kind === "edit" ? <EditResourceDialog resource={dialog.resource} onClose={close} /> : null}
      {dialog?.kind === "room" ? <RoomProfileDialog resource={dialog.resource} onClose={close} /> : null}
      {dialog?.kind === "retire" ? <RetireResourceDialog resource={dialog.resource} onClose={close} /> : null}
    </>
  );
}

function Equipment({ onDialog, canRequest }: { onDialog: (dialog: Dialog) => void; canRequest: boolean }) {
  const t = useTranslations("CompanyResourceFlow.equipment");
  const { company, departmentId } = useCompany();
  const resources = useResourceRows(company.id);
  const types = useResourceTypeRows(company.id);
  const [filter, setFilter] = useState<Filter>("active");
  if (resources.isError) return <ErrorState onRetry={() => void resources.refetch()} />;
  if (!resources.data) return <AccessLoading />;
  const scoped = resources.data.filter((row) => row.room === null && (departmentId === null || row.departmentId === departmentId));
  const shown = scoped.filter((row) => (filter === "active") === (row.state === "active"));
  const typeTitle = (row: ResourceRow) => (row.typeId ? (types.data ?? []).find((type) => type.id === row.typeId)?.title : undefined);
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
      <ProductCard as="section" aria-label={t("title")} className="gap-3">
        <PillGroup<Filter>
          label={t("filter")}
          value={filter}
          onValueChange={setFilter}
          options={(["active", "retired"] as const).map((key) => ({ value: key, label: t(`state.${key}`), count: scoped.filter((row) => (key === "active") === (row.state === "active")).length }))}
        />
        {shown.length === 0 ? <EmptyState icon={Archive} title={t("empty")} size="compact" /> : null}
        <ul className="flex flex-col gap-1.5">
          {shown.map((row) => (
            <li key={row.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-row px-3 py-2.5 inset-ring inset-ring-line">
              <button type="button" className="flex min-w-0 flex-col text-start" onClick={() => onDialog({ kind: "open", resource: row })} aria-label={t("openItem", { name: row.title })}>
                <span className="truncate text-sm font-bold text-fg">
                  <bdi>{row.title}</bdi>
                </span>
                <span className="flex flex-wrap items-center gap-x-2 text-xs text-fg-secondary">
                  {typeTitle(row) ? <bdi>{typeTitle(row)}</bdi> : <span>{t("noType")}</span>}
                  <span className="rounded-pill bg-scope-soft px-2 py-0.5 font-bold text-scope-deep">
                    <bdi>{row.departmentName}</bdi>
                  </span>
                </span>
              </button>
              <span className="flex items-center gap-1.5">
                <StatusChip tone={row.state === "active" ? "success" : "neutral"}>{t(`state.${row.state}`)}</StatusChip>
                {canRequest && row.state === "active" && row.typeId ? (
                  <Button size="sm" variant="ghost" onClick={() => onDialog({ kind: "request", resource: row })} aria-label={t("requestItem", { name: row.title })}>
                    {t("request")}
                  </Button>
                ) : null}
                {row.canManage && row.state === "active" ? <RowMenu row={row} onDialog={onDialog} /> : null}
              </span>
            </li>
          ))}
        </ul>
        <p className="text-xs text-fg-muted">{t("note")}</p>
      </ProductCard>
      <RequestsPanel onNew={canRequest ? () => onDialog({ kind: "request", resource: null }) : null} />
    </div>
  );
}

function RowMenu({ row, onDialog }: { row: ResourceRow; onDialog: (dialog: Dialog) => void }) {
  const t = useTranslations("CompanyResourceFlow.equipment");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton icon={Ellipsis} size="sm" variant="ghost" label={t("menu", { name: row.title })} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => onDialog({ kind: "open", resource: row })}>{t("details")}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onDialog({ kind: "edit", resource: row })}>{t("edit")}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onDialog({ kind: "room", resource: row })}>{row.room ? t("roomSettings") : t("makeRoom")}</DropdownMenuItem>
        <DropdownMenuItem tone="destructive" onSelect={() => onDialog({ kind: "retire", resource: row })}>
          {t("retire")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const DAY_START = 8;
const DAY_END = 18;

function Rooms({ onDialog, canRequest }: { onDialog: (dialog: Dialog) => void; canRequest: boolean }) {
  const t = useTranslations("CompanyResourceFlow.rooms");
  const { company, departmentId } = useCompany();
  const format = useCompanyFormat(company.currency);
  const [day, setDay] = useState<string | null>(getPlannerToday());
  const rooms = useRoomRows(company.id, day ?? getPlannerToday());
  const resources = useResourceRows(company.id);
  if (rooms.isError) return <ErrorState onRetry={() => void rooms.refetch()} />;
  if (!rooms.data || !resources.data) return <AccessLoading />;
  const list = rooms.data.filter((room) => departmentId === null || room.departmentId === departmentId);
  const resourceOf = (room: RoomRow) => resources.data.find((row) => row.id === room.id);
  const hours = Array.from({ length: DAY_END - DAY_START + 1 }, (_, index) => DAY_START + index).filter((hour) => hour % 2 === 0);
  const current = day ?? getPlannerToday();
  const place = (instant: string) => Math.min(DAY_END * 60, Math.max(DAY_START * 60, minutesFromDayStart(instant, current)));
  return (
    <ProductCard as="section" aria-label={t("title", { day: format.day(current) })} className="gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="type-title text-fg">{t("title", { day: format.day(current) })}</h2>
        <DayField label={t("day")} emptyLabel={t("day")} value={day} onChange={(value) => setDay(value ?? getPlannerToday())} />
      </div>
      {list.length === 0 ? <EmptyState title={t("empty")} description={t("emptyBody")} size="compact" /> : null}
      <ul className="flex flex-col gap-2">
        {list.map((room) => {
          const resource = resourceOf(room);
          return (
            <li key={room.id} className="grid gap-3 rounded-row px-3 py-2.5 inset-ring inset-ring-line sm:grid-cols-[10rem_minmax(0,1fr)_auto] sm:items-center">
              <div className="flex flex-col">
                <bdi className="text-sm font-bold text-fg">{room.name}</bdi>
                <span className="text-xs text-fg-secondary">
                  {t("seats", { n: room.seats === null ? "—" : format.number(room.seats) })} · {t("floor", { floor: room.floor ?? "—" })}
                </span>
              </div>
              <div className="relative h-9 rounded-pill bg-subtle" role="img" aria-label={t("timeline", { room: room.name })}>
                {room.bookings.map((booking) => {
                  const start = ((place(booking.from) - DAY_START * 60) / ((DAY_END - DAY_START) * 60)) * 100;
                  const width = ((place(booking.to) - place(booking.from)) / ((DAY_END - DAY_START) * 60)) * 100;
                  if (width <= 0) return null;
                  return (
                    <span
                      key={booking.id}
                      className={cn("absolute inset-y-1 flex items-center overflow-hidden rounded-pill px-2 text-[0.6875rem] font-bold", booking.mine ? "bg-scope-deep text-on-accent" : "bg-raised text-fg-secondary")}
                      style={{ insetInlineStart: `${start}%`, width: `${width}%` }}
                    >
                      <span className="truncate">{booking.title ?? t("busy")}</span>
                    </span>
                  );
                })}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {resource?.canManage ? (
                  <>
                    <Button size="sm" variant="secondary" onClick={() => onDialog({ kind: "open", resource })}>
                      {t("bookings")}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => onDialog({ kind: "room", resource })}>
                      {t("settings")}
                    </Button>
                  </>
                ) : canRequest && resource && resource.typeId ? (
                  <Button size="sm" variant="secondary" onClick={() => onDialog({ kind: "request", resource })}>
                    {t("request")}
                  </Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="flex justify-between px-1 text-[0.6875rem] text-fg-muted sm:ms-[10.75rem] sm:me-24" aria-hidden="true">
        {hours.map((hour) => (
          <span key={hour} className="tabular">
            {format.number(hour)}:00
          </span>
        ))}
      </p>
      <p className="text-xs text-fg-muted">{t("note")}</p>
      {canRequest ? <RequestsPanelHint /> : null}
    </ProductCard>
  );
}

function RequestsPanelHint() {
  const t = useTranslations("CompanyResourceFlow.rooms");
  return <p className="text-xs text-fg-muted">{t("requestHint")}</p>;
}
