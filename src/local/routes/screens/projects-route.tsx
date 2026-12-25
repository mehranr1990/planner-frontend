"use client";

// /projects and /projects/:id/:module/:sub — the real online Project screens on the local repositories (P16).
// The tree mirrors the online layout (ProjectGate around the module page, ProjectSheetHost for ?sheet=project-new).
// Collaboration-only modules (announcements, channels) are explicit "not available on this device".
// `personalGap` is NOT set here: no Project screen reads it.
import { Suspense } from "react";
import { AccessLoading } from "@/components/feedback/access-state";
import { AllProjectsScreen } from "@/features/projects/all/all-projects-screen";
import { AnalyticsScreen } from "@/features/projects/analytics/analytics-screen";
import { ProjectBoardScreen } from "@/features/projects/board/project-board-screen";
import { ProjectCalendarScreen } from "@/features/projects/calendar/project-calendar-screen";
import { DocumentsScreen } from "@/features/projects/documents/documents-screen";
import { FilesScreen } from "@/features/projects/files/files-screen";
import { ProjectFlowScreen } from "@/features/projects/flow/project-flow-screen";
import { GanttScreen } from "@/features/projects/gantt/gantt-screen";
import { MembersScreen } from "@/features/projects/members/members-screen";
import { MilestonesScreen } from "@/features/projects/milestones/milestones-screen";
import { HeldProjectBannerContext, ProjectGate, ProjectsLocalModeContext } from "@/features/projects/project-gate";
import { RiskDetailView } from "@/features/projects/risks/risk-detail-view";
import { RisksScreen } from "@/features/projects/risks/risks-screen";
import { ProjectSheetHost } from "@/features/projects/sheets/project-sheet-host";
import { SettingsScreen } from "@/features/projects/settings/settings-screen";
import { ProjectTaskDetailView } from "@/features/projects/task-detail/project-task-detail-view";
import { ProjectTasksScreen } from "@/features/projects/tasks/project-tasks-screen";
import { TimelineScreen } from "@/features/projects/timeline/timeline-screen";
import { WorkloadScreen } from "@/features/projects/workload/workload-screen";
import { NotAvailableNotice } from "./not-available";
import { HeldProjectBanner } from "./held-project-banner";
import { LocalProjectDraftProvider } from "./project-draft-persistence";
import { ProjectOverviewScreen } from "@/features/projects/overview/overview-screen";

function Module({ module, sub }: { module: string | undefined; sub: string | undefined }) {
  switch (module) {
    case undefined:
      return <ProjectOverviewScreen />;
    case "tasks":
      return sub ? <section className="mx-auto flex w-full max-w-[560px] flex-col"><ProjectTaskDetailView taskId={sub} variant="page" /></section> : <ProjectTasksScreen />;
    case "board":
      return <ProjectBoardScreen />;
    case "flow":
      return <ProjectFlowScreen />;
    case "gantt":
      return <GanttScreen />;
    case "timeline":
      return <TimelineScreen />;
    case "calendar":
      return <ProjectCalendarScreen />;
    case "milestones":
      return <MilestonesScreen />;
    case "risks":
      return sub ? <section className="mx-auto flex w-full max-w-[560px] flex-col"><RiskDetailView riskId={sub} variant="page" /></section> : <RisksScreen />;
    case "workload":
      return <WorkloadScreen />;
    case "members":
      return <MembersScreen />;
    case "files":
      return <FilesScreen />;
    case "documents":
      return <DocumentsScreen />;
    case "analytics":
      return <AnalyticsScreen />;
    case "settings":
      return <SettingsScreen />;
    default:
      // announcements, channels and anything else: refused honestly (never an empty page).
      return <NotAvailableNotice feature={`projects-${module}`} />;
  }
}

// Passed as a render function (not a component type) so the shared gate never creates a component during render.
const renderHeldBanner = (props: { projectId: string; className?: string }) => <HeldProjectBanner {...props} />;

export default function ProjectsRoute({ params }: { params: Record<string, string> }) {
  const { id, module, sub } = params;
  return (
    <ProjectsLocalModeContext.Provider value>
    <HeldProjectBannerContext.Provider value={renderHeldBanner}>
    <LocalProjectDraftProvider>
    <Suspense fallback={<AccessLoading />}>
      {id ? (
        <ProjectGate>
          <Module module={module} sub={sub} />
        </ProjectGate>
      ) : (
        <AllProjectsScreen />
      )}
      <ProjectSheetHost />
    </Suspense>
    </LocalProjectDraftProvider>
    </HeldProjectBannerContext.Provider>
    </ProjectsLocalModeContext.Provider>
  );
}
