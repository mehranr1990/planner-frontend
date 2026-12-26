"use client";

// The online shell's look on this device: the same top-bar islands, context switcher and floating rail as the
// online ShellFrame, wired to local data only. Parts that need a server (Teams, Companies, Social, Messages, the
// sign-out profile menu, sample workspaces) stay visible but are not clickable, and say so. Nothing is fabricated.
import { ChevronDown, MessageSquare, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ContextSwitcherPanel } from "@/components/navigation/context-switcher-panel";
import { ContextSwitcherTrigger } from "@/components/navigation/context-switcher-trigger";
import { FloatingRail } from "@/components/navigation/floating-rail";
import { AppShell } from "@/components/shell/app-shell";
import { ScheduleIsland } from "@/components/shell/schedule-island";
import type { ScheduleBlock } from "@/components/shell/schedule";
import { ScopeBoundary } from "@/components/shell/scope-boundary";
import { ShellSearchButton } from "@/components/shell/shell-actions";
import { shellIslandClassName } from "@/components/shell/shell-island";
import { ShellProvider, useShell, type ShellWorkspaces } from "@/components/shell/shell-provider";
import { ShellHomeLink, TopBar } from "@/components/shell/top-bar";
import { useShellScope } from "@/components/shell/use-shell-ui";
import { IconButton } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { DigitsToggle, MobileShellNav } from "@/components/shell/mobile-shell";
import { ProjectQuickCreateMenu } from "@/features/projects/shell/project-quick-create";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { getPlannerNow } from "@/data/clock";
import { useProjectDirectory } from "@/data/project-queries";
import { useBlocks } from "@/data/queries";
import { getAppContext, projectHref } from "@/features/navigation/contexts";
import type { ContextId } from "@/features/navigation/types";
import { ProjectSwitcherList } from "@/features/projects/shell/project-switcher-list";
import { useCurrentProjectAccess } from "@/features/projects/use-current-project";
import { useContextualAdd } from "@/features/sheets/contextual-add";
import { dayOfInstant } from "@/lib/dates/clock-time";
import { useProfileName } from "../device";
import { useLocalProfile } from "./adapters";
import { LocalNotificationsBell } from "./local-notifications-bell";
import { bootMessages as m, bt } from "./messages";
import { useBootLang } from "./use-lang";

const PERSONAL_SPACE = "personal";
const NO_WORKSPACES: ShellWorkspaces = { personal: [], project: [], team: [], company: [], social: [] };
const PROFILE = { name: "", detail: "" };
const UNAVAILABLE: ContextId[] = ["team", "company", "social"];

/** The name asked for at first run (or "This device" until there is one). */
function useDisplayName(): { name: string; initials: string } {
  const lang = useBootLang();
  const { db } = useLocalProfile();
  const stored = useProfileName(db).name?.trim() ?? "";
  const name = stored || bt(m.deviceSpace, lang);
  const initials = stored ? Array.from(stored).slice(0, 2).join("").toUpperCase() : "";
  return { name, initials };
}

function useLocalWorkspaces(): ShellWorkspaces {
  const { name } = useDisplayName();
  return useMemo(() => ({ ...NO_WORKSPACES, personal: [{ id: PERSONAL_SPACE, name }] }), [name]);
}

/** The account island: initials of the chosen name, opens Settings (the online menu's sign-out has no meaning here). */
function LocalAvatar({ className }: { className?: string }) {
  const lang = useBootLang();
  const { initials } = useDisplayName();
  return (
    <Link
      href="/personal/settings"
      prefetch={false}
      aria-label={bt(m.navSettings, lang)}
      className={
        className ??
        "grid size-12 shrink-0 place-items-center rounded-full bg-scope-soft text-sm font-bold text-scope-deep hover:bg-raised"
      }
    >
      <bdi aria-hidden="true">{initials || "•"}</bdi>
    </Link>
  );
}

/** Today's blocks from this device, re-read every minute (same cache entry as My Day). */
function LocalSchedule() {
  const [instant, setInstant] = useState(getPlannerNow);
  useEffect(() => {
    const timer = window.setInterval(() => setInstant(getPlannerNow()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const { data, isPending } = useBlocks(dayOfInstant(instant));
  const blocks = useMemo<ScheduleBlock[]>(
    () =>
      (data ?? []).map((block) => ({
        id: block.id,
        title: block.title,
        start: new Date(block.start),
        end: new Date(block.end),
        scope: block.scope,
      })),
    [data],
  );
  const now = new Date(instant);
  return <ScheduleIsland date={now} now={now} blocks={blocks} loading={isPending} />;
}

/** The online switcher's panel on local data: Personal and Projects open; the rest are listed but disabled. */
function LocalContextSwitcher({ variant = "pill" }: { variant?: "pill" | "header" }) {
  const t = useTranslations("Navigation");
  const lang = useBootLang();
  const router = useRouter();
  const scope = useShellScope();
  const { workspaces } = useShell();
  const [open, setOpen] = useState(false);
  const directory = useProjectDirectory();
  const current = useCurrentProjectAccess();
  const go = (href: string) => {
    setOpen(false);
    router.push(href);
  };
  const label = t(getAppContext(scope).labelKey);
  const name = scope === "project" ? (current.project?.name ?? label) : (workspaces.personal[0]?.name ?? label);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {variant === "header" ? (
          <button
            type="button"
            aria-haspopup="dialog"
            className="group flex min-h-touch min-w-0 flex-1 items-center gap-1.5 rounded-row text-start text-fg"
          >
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="text-xs font-semibold text-fg-secondary group-aria-expanded:text-scope-deep">{label}</span>
              <bdi className="truncate type-title">{name}</bdi>
            </span>
            <Icon icon={ChevronDown} size={16} className="shrink-0 transition-transform group-aria-expanded:rotate-180" />
            <span className="sr-only">{t("switcher.label")}</span>
          </button>
        ) : (
          <ContextSwitcherTrigger context={scope} workspaceName={name} className="max-w-64" />
        )}
      </PopoverTrigger>
      <PopoverContent unstyled asChild align="start" aria-label={t("switcher.label")}>
        <ContextSwitcherPanel
          activeContext={scope}
          activeWorkspaceId={scope === "project" ? current.projectId : PERSONAL_SPACE}
          workspaces={workspaces}
          data-scope={scope}
          className="max-h-(--radix-popover-content-available-height) overflow-y-auto"
          unavailable={UNAVAILABLE}
          unavailableHint={bt(m.notAvailableTitle, lang)}
          onSelect={(context) => go(getAppContext(context).basePath)}
          projects={
            <ProjectSwitcherList
              directory={directory.data}
              invitations={[]}
              activeProjectId={current.projectId}
              onOpen={(projectId) => go(projectHref(projectId))}
              onAllProjects={() => go("/projects")}
              onNewProject={() => go("/projects")}
            />
          }
        />
      </PopoverContent>
    </Popover>
  );
}

function QuickAddButton() {
  const t = useTranslations("Shell.quickAdd");
  const add = useContextualAdd();
  return <IconButton icon={Plus} label={t("title")} aria-haspopup="dialog" onClick={add} />;
}

function LocalActions() {
  const lang = useBootLang();
  const scope = useShellScope();
  const t = useTranslations("Shell");
  return (
    <div role="group" aria-label={t("actions")} className={shellIslandClassName}>
      <ShellSearchButton />
      {scope === "project" ? <ProjectQuickCreateMenu /> : <QuickAddButton />}
      <IconButton icon={MessageSquare} label={bt(m.navMessages, lang)} disabled title={bt(m.notAvailableTitle, lang)} />
      <LocalNotificationsBell />
      <LocalAvatar />
    </div>
  );
}

function LocalMobileHeader() {
  const lang = useBootLang();
  const roundIsland = "bg-surface shadow-island hover:bg-subtle";
  return (
    <div className="flex min-w-0 items-center gap-3">
      <LocalAvatar className="grid size-touch shrink-0 place-items-center rounded-full bg-scope-soft text-sm font-bold text-scope-deep" />
      <LocalContextSwitcher variant="header" />
      <DigitsToggle />
      <IconButton
        icon={MessageSquare}
        label={bt(m.navMessages, lang)}
        disabled
        title={bt(m.notAvailableTitle, lang)}
        className={roundIsland}
      />
      <LocalNotificationsBell />
    </div>
  );
}

export function LocalShell({ children }: { children: ReactNode }) {
  const workspaces = useLocalWorkspaces();
  return (
    <ShellProvider workspaces={workspaces} profile={PROFILE}>
      <ScopeBoundary>
        <AppShell
          topBar={
            <TopBar
              homeHref="/personal"
              contextSwitcher={<LocalContextSwitcher />}
              schedule={<LocalSchedule />}
              actions={<LocalActions />}
            />
          }
          rail={<FloatingRail />}
          mobileHeader={<LocalMobileHeader />}
          mobileNav={<MobileShellNav />}
        >
          {children}
        </AppShell>
      </ScopeBoundary>
    </ShellProvider>
  );
}
