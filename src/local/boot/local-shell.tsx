"use client";

// The online shell's look on this device: the same top-bar islands, context switcher and floating rail as the
// online ShellFrame, wired to local data only. Parts that need a server (Teams, Companies, Social, Messages, the
// sign-out profile menu, sample workspaces) stay visible but are not clickable, and say so. Nothing is fabricated.
import { MessageSquare, Plus, User } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ContextNavList } from "@/components/navigation/context-nav-list";
import { ContextSwitcherPanel } from "@/components/navigation/context-switcher-panel";
import { ContextSwitcherTrigger } from "@/components/navigation/context-switcher-trigger";
import { FloatingRail } from "@/components/navigation/floating-rail";
import { MobileBottomNav } from "@/components/navigation/mobile-bottom-nav";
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
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { getPlannerNow } from "@/data/clock";
import { useProjectDirectory } from "@/data/project-queries";
import { useBlocks } from "@/data/queries";
import { getAppContext, projectHref } from "@/features/navigation/contexts";
import type { ContextId } from "@/features/navigation/types";
import { ProjectSwitcherList } from "@/features/projects/shell/project-switcher-list";
import { useCurrentProjectAccess } from "@/features/projects/use-current-project";
import { useOpenSheet } from "@/features/sheets/sheet-params";
import { dayOfInstant } from "@/lib/dates/clock-time";
import { LocalNotificationsBell } from "./local-notifications-bell";
import { bootMessages as m, bt } from "./messages";
import { useBootLang } from "./use-lang";

const PERSONAL_SPACE = "personal";
const NO_WORKSPACES: ShellWorkspaces = { personal: [], project: [], team: [], company: [], social: [] };
const PROFILE = { name: "", detail: "" };
const UNAVAILABLE: ContextId[] = ["team", "company", "social"];

function useLocalWorkspaces(): ShellWorkspaces {
  const lang = useBootLang();
  return useMemo(
    () => ({ ...NO_WORKSPACES, personal: [{ id: PERSONAL_SPACE, name: bt(m.deviceSpace, lang) }] }),
    [lang],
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
function LocalContextSwitcher() {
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
        <ContextSwitcherTrigger context={scope} workspaceName={name} className="max-w-64" />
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
  const openSheet = useOpenSheet();
  return <IconButton icon={Plus} label={t("title")} aria-haspopup="dialog" onClick={() => openSheet("quick-add")} />;
}

function LocalActions() {
  const lang = useBootLang();
  const t = useTranslations("Shell");
  return (
    <div role="group" aria-label={t("actions")} className={shellIslandClassName}>
      <ShellSearchButton />
      <QuickAddButton />
      <IconButton icon={MessageSquare} label={bt(m.navMessages, lang)} disabled title={bt(m.notAvailableTitle, lang)} />
      <LocalNotificationsBell />
      <Link
        href="/personal/settings"
        prefetch={false}
        aria-label={bt(m.navSettings, lang)}
        className="grid size-12 shrink-0 place-items-center rounded-full bg-scope-soft text-scope-deep hover:bg-raised"
      >
        <User size={20} aria-hidden="true" />
      </Link>
    </div>
  );
}

function LocalMobileHeader() {
  const t = useTranslations("Shell");
  return (
    <div className="flex items-center gap-2.5">
      <ShellHomeLink href="/personal" className="size-12" />
      <div className="flex-1" />
      <div role="group" aria-label={t("actions")} className={shellIslandClassName}>
        <ShellSearchButton />
        <LocalNotificationsBell />
      </div>
    </div>
  );
}

function LocalMobileNav() {
  const t = useTranslations("Shell.quickAdd");
  const tNav = useTranslations("Navigation");
  const openSheet = useOpenSheet();
  const [more, setMore] = useState(false);
  const scope = useShellScope();
  return (
    <>
      <MobileBottomNav
        fabLabel={t("title")}
        onFabClick={() => openSheet("quick-add")}
        onMoreClick={() => setMore(true)}
        moreExpanded={more}
      />
      <Sheet open={more} onOpenChange={setMore}>
        <SheetContent
          side="bottom"
          title={tNav(getAppContext(scope).labelKey)}
          data-scope={scope}
          className="max-h-[85dvh] overflow-y-auto"
        >
          <ContextNavList onNavigate={() => setMore(false)} />
        </SheetContent>
      </Sheet>
    </>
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
          mobileNav={<LocalMobileNav />}
        >
          {children}
        </AppShell>
      </ScopeBoundary>
    </ShellProvider>
  );
}
