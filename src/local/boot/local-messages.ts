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
import enLocalDevice from "@/messages/en/localDevice.json";
import faLocalDevice from "@/messages/fa/localDevice.json";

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
  },
} satisfies Record<Locale, Record<string, unknown>>;

export const LOCAL_NAMESPACES: readonly string[] = Object.keys(localMessages.en);
