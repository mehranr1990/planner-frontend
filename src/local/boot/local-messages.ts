// The next-intl namespaces the mounted real screens read (not the whole catalogue: the spike measured the full
// bundle in the entry chunks). local-messages.test.ts scans the mounted screens' import graph and fails when
// a namespace they read is missing here. Add a namespace here when a new screen is mounted.
import type { Locale } from "@/lib/locale/config";
import enInsights from "@/messages/en/insights.json";
import faInsights from "@/messages/fa/insights.json";
import enReview from "@/messages/en/review.json";
import faReview from "@/messages/fa/review.json";
import enOverview from "@/messages/en/overview.json";
import faOverview from "@/messages/fa/overview.json";
import enBrainDump from "@/messages/en/brainDump.json";
import faBrainDump from "@/messages/fa/brainDump.json";
import enShutdown from "@/messages/en/shutdown.json";
import faShutdown from "@/messages/fa/shutdown.json";
import enJournal from "@/messages/en/journal.json";
import faJournal from "@/messages/fa/journal.json";
import enFinance from "@/messages/en/finance.json";
import faFinance from "@/messages/fa/finance.json";
import enAuth from "@/messages/en/auth.json";
import enCalendar from "@/messages/en/calendar.json";
import enCommon from "@/messages/en/common.json";
import enFeedback from "@/messages/en/feedback.json";
import enFocus from "@/messages/en/focus.json";
import enGoals from "@/messages/en/goals.json";
import enHabits from "@/messages/en/habits.json";
import enInbox from "@/messages/en/inbox.json";
import enMyDay from "@/messages/en/myDay.json";
import enNavigation from "@/messages/en/navigation.json";
import enPersonal from "@/messages/en/personal.json";
import enServices from "@/messages/en/services.json";
import enSettings from "@/messages/en/settings.json";
import enNotificationCenter from "@/messages/en/notificationCenter.json";
import faNotificationCenter from "@/messages/fa/notificationCenter.json";
import enShell from "@/messages/en/shell.json";
import enTasks from "@/messages/en/tasks.json";
import enUi from "@/messages/en/ui.json";
import faAuth from "@/messages/fa/auth.json";
import faCalendar from "@/messages/fa/calendar.json";
import faCommon from "@/messages/fa/common.json";
import faFeedback from "@/messages/fa/feedback.json";
import faFocus from "@/messages/fa/focus.json";
import faGoals from "@/messages/fa/goals.json";
import faHabits from "@/messages/fa/habits.json";
import faInbox from "@/messages/fa/inbox.json";
import faMyDay from "@/messages/fa/myDay.json";
import faNavigation from "@/messages/fa/navigation.json";
import faPersonal from "@/messages/fa/personal.json";
import faServices from "@/messages/fa/services.json";
import faSettings from "@/messages/fa/settings.json";
import faShell from "@/messages/fa/shell.json";
import faTasks from "@/messages/fa/tasks.json";
import faUi from "@/messages/fa/ui.json";
import enP16Projects from "@/messages/en/projects.json";
import faP16Projects from "@/messages/fa/projects.json";
import enP16Access from "@/messages/en/access.json";
import faP16Access from "@/messages/fa/access.json";
import enP16ContextShell from "@/messages/en/contextShell.json";
import faP16ContextShell from "@/messages/fa/contextShell.json";
import enP16Project from "@/messages/en/project.json";
import faP16Project from "@/messages/fa/project.json";
import enP16ProjectWork from "@/messages/en/projectWork.json";
import faP16ProjectWork from "@/messages/fa/projectWork.json";
import enP16Milestones from "@/messages/en/milestones.json";
import faP16Milestones from "@/messages/fa/milestones.json";
import enP16ProjectTasks from "@/messages/en/projectTasks.json";
import faP16ProjectTasks from "@/messages/fa/projectTasks.json";
import enP16ProjectBoard from "@/messages/en/projectBoard.json";
import faP16ProjectBoard from "@/messages/fa/projectBoard.json";
import enP16CaseFlow from "@/messages/en/caseFlow.json";
import faP16CaseFlow from "@/messages/fa/caseFlow.json";
import enP16PeopleWorkload from "@/messages/en/peopleWorkload.json";
import faP16PeopleWorkload from "@/messages/fa/peopleWorkload.json";
import enP16Gantt from "@/messages/en/gantt.json";
import faP16Gantt from "@/messages/fa/gantt.json";
import enP16Timeline from "@/messages/en/timeline.json";
import faP16Timeline from "@/messages/fa/timeline.json";
import enP16ProjectCalendar from "@/messages/en/projectCalendar.json";
import faP16ProjectCalendar from "@/messages/fa/projectCalendar.json";
import enP16Messaging from "@/messages/en/messaging.json";
import faP16Messaging from "@/messages/fa/messaging.json";
import enP16SharedSh4a from "@/messages/en/sharedSh4a.json";
import faP16SharedSh4a from "@/messages/fa/sharedSh4a.json";
import enP16ProjectTask from "@/messages/en/projectTask.json";
import faP16ProjectTask from "@/messages/fa/projectTask.json";
import enP16ProjectGoals from "@/messages/en/projectGoals.json";
import faP16ProjectGoals from "@/messages/fa/projectGoals.json";
import enP16Risks from "@/messages/en/risks.json";
import faP16Risks from "@/messages/fa/risks.json";
import enP16Risk from "@/messages/en/risk.json";
import faP16Risk from "@/messages/fa/risk.json";
import enP16Workload from "@/messages/en/workload.json";
import faP16Workload from "@/messages/fa/workload.json";
import enP16Members from "@/messages/en/members.json";
import faP16Members from "@/messages/fa/members.json";
import enP16People from "@/messages/en/people.json";
import faP16People from "@/messages/fa/people.json";
import enP16Teams from "@/messages/en/teams.json";
import faP16Teams from "@/messages/fa/teams.json";
import enP16Team from "@/messages/en/team.json";
import faP16Team from "@/messages/fa/team.json";
import enP16Files from "@/messages/en/files.json";
import faP16Files from "@/messages/fa/files.json";
import enP16Analytics from "@/messages/en/analytics.json";
import faP16Analytics from "@/messages/fa/analytics.json";
import enP16ProjectFigures from "@/messages/en/projectFigures.json";
import faP16ProjectFigures from "@/messages/fa/projectFigures.json";
import enP16ProjectSettings from "@/messages/en/projectSettings.json";
import faP16ProjectSettings from "@/messages/fa/projectSettings.json";
import enP16Recovery from "@/messages/en/recovery.json";
import faP16Recovery from "@/messages/fa/recovery.json";
import enLocalDevice from "@/messages/en/localDevice.json";
import faLocalDevice from "@/messages/fa/localDevice.json";
import enLocalDiagnostics from "@/messages/en/localDiagnostics.json";
import faLocalDiagnostics from "@/messages/fa/localDiagnostics.json";
import enLocalVoice from "@/messages/en/localVoice.json";
import faLocalVoice from "@/messages/fa/localVoice.json";
import enLocalHeld from "@/messages/en/localHeld.json";
import enLocalSync from "@/messages/en/localSync.json";
import faLocalHeld from "@/messages/fa/localHeld.json";
import faLocalSync from "@/messages/fa/localSync.json";

export const localMessages = {
  en: {
    Common: enCommon,
    Auth: enAuth,
    UI: enUi,
    Feedback: enFeedback,
    Navigation: enNavigation,
    Personal: enPersonal,
    MyDay: enMyDay,
    Tasks: enTasks,
    Inbox: enInbox,
    Calendar: enCalendar,
    Shell: enShell,
    NotificationCenter: enNotificationCenter,
    Services: enServices,
    Settings: enSettings,
    Focus: enFocus,
    Goals: enGoals,
    Habits: enHabits,
    Overview: enOverview,
    BrainDump: enBrainDump,
    Shutdown: enShutdown,
    Journal: enJournal,
    Finance: enFinance,
    Insights: enInsights,
    Review: enReview,
    LocalDevice: enLocalDevice,
    LocalDiagnostics: enLocalDiagnostics,
    LocalVoice: enLocalVoice,
    LocalHeld: enLocalHeld,
    LocalSync: enLocalSync,
    Projects: enP16Projects,
    Access: enP16Access,
    ContextShell: enP16ContextShell,
    Project: enP16Project,
    ProjectWork: enP16ProjectWork,
    Milestones: enP16Milestones,
    ProjectTasks: enP16ProjectTasks,
    ProjectBoard: enP16ProjectBoard,
    CaseFlow: enP16CaseFlow,
    PeopleWorkload: enP16PeopleWorkload,
    Gantt: enP16Gantt,
    Timeline: enP16Timeline,
    ProjectCalendar: enP16ProjectCalendar,
    Msg: enP16Messaging,
    SharedSh4a: enP16SharedSh4a,
    ProjectTask: enP16ProjectTask,
    ProjectGoals: enP16ProjectGoals,
    Risks: enP16Risks,
    Risk: enP16Risk,
    Workload: enP16Workload,
    Members: enP16Members,
    People: enP16People,
    Teams: enP16Teams,
    Team: enP16Team,
    Files: enP16Files,
    Analytics: enP16Analytics,
    ProjectFigures: enP16ProjectFigures,
    ProjectSettings: enP16ProjectSettings,
    Recovery: enP16Recovery,
  },
  fa: {
    Common: faCommon,
    Auth: faAuth,
    UI: faUi,
    Feedback: faFeedback,
    Navigation: faNavigation,
    Personal: faPersonal,
    MyDay: faMyDay,
    Tasks: faTasks,
    Inbox: faInbox,
    Calendar: faCalendar,
    Shell: faShell,
    NotificationCenter: faNotificationCenter,
    Services: faServices,
    Settings: faSettings,
    Focus: faFocus,
    Goals: faGoals,
    Habits: faHabits,
    Overview: faOverview,
    BrainDump: faBrainDump,
    Shutdown: faShutdown,
    Journal: faJournal,
    Finance: faFinance,
    Insights: faInsights,
    Review: faReview,
    LocalDevice: faLocalDevice,
    LocalDiagnostics: faLocalDiagnostics,
    LocalVoice: faLocalVoice,
    LocalHeld: faLocalHeld,
    LocalSync: faLocalSync,
    Projects: faP16Projects,
    Access: faP16Access,
    ContextShell: faP16ContextShell,
    Project: faP16Project,
    ProjectWork: faP16ProjectWork,
    Milestones: faP16Milestones,
    ProjectTasks: faP16ProjectTasks,
    ProjectBoard: faP16ProjectBoard,
    CaseFlow: faP16CaseFlow,
    PeopleWorkload: faP16PeopleWorkload,
    Gantt: faP16Gantt,
    Timeline: faP16Timeline,
    ProjectCalendar: faP16ProjectCalendar,
    Msg: faP16Messaging,
    SharedSh4a: faP16SharedSh4a,
    ProjectTask: faP16ProjectTask,
    ProjectGoals: faP16ProjectGoals,
    Risks: faP16Risks,
    Risk: faP16Risk,
    Workload: faP16Workload,
    Members: faP16Members,
    People: faP16People,
    Teams: faP16Teams,
    Team: faP16Team,
    Files: faP16Files,
    Analytics: faP16Analytics,
    ProjectFigures: faP16ProjectFigures,
    ProjectSettings: faP16ProjectSettings,
    Recovery: faP16Recovery,
  },
} satisfies Record<Locale, Record<string, unknown>>;

export const LOCAL_NAMESPACES: readonly string[] = Object.keys(localMessages.en);
