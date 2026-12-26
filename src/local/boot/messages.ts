// The local shell's own bilingual strings (the global catalogue has no keys for these).
export type BootLang = "fa" | "en";

type Pair = { fa: string; en: string };

export const bootMessages = {
  appName: { fa: "برنامه‌ریز مهران", en: "Mehran Planner" },
  notAvailableTitle: { fa: "هنوز بدون اینترنت در دسترس نیست", en: "Not available offline yet" },
  notAvailableBody: {
    fa: "این بخش هنوز روی داده‌های محلی دستگاه ساخته نشده است. چیزی ساختگی نشان داده نمی‌شود؛ به محض آماده شدن، همین‌جا باز می‌شود.",
    en: "This section is not built on this device's local data yet. Nothing made-up is shown; it will open here once it is ready.",
  },
  notFoundTitle: { fa: "صفحه پیدا نشد", en: "Page not found" },
  notFoundBody: { fa: "این نشانی در بخش محلی برنامه وجود ندارد.", en: "This address does not exist in the local part of the app." },
  goTasks: { fa: "رفتن به وظایف", en: "Go to Tasks" },
  loading: { fa: "در حال بارگذاری…", en: "Loading…" },
  opening: { fa: "در حال باز کردن پایگاه داده محلی…", en: "Opening the local database…" },
  storageError: { fa: "پایگاه داده محلی باز نشد.", en: "The local database could not be opened." },
  retry: { fa: "تلاش دوباره", en: "Try again" },
  dbClosed: {
    fa: "این زبانه دیگر به پایگاه داده وصل نیست. برای ادامه، صفحه را دوباره باز کنید.",
    en: "This tab is no longer connected to the database. Reload to continue.",
  },
  reload: { fa: "بارگذاری دوباره", en: "Reload" },
  somethingWrong: { fa: "این صفحه نمایش داده نشد.", en: "This screen could not be shown." },
  navLabel: { fa: "ناوبری محلی", en: "Local navigation" },
  loginTitle: { fa: "به برنامه‌ریز مهران خوش آمدید", en: "Welcome to Mehran Planner" },
  loginBody: {
    fa: "برای همگام‌سازی و داشتن حساب، وارد شوید یا حساب بسازید. می‌توانید هم بدون حساب ادامه دهید؛ داده‌های شما روی همین دستگاه می‌ماند.",
    en: "Sign in or create an account, or continue without one. Your data stays on this device.",
  },
  loginSignIn: { fa: "ورود یا ساخت حساب", en: "Sign in or create account" },
  loginSkip: { fa: "فعلاً رد می‌کنم", en: "Skip for now" },
  loginOffline: { fa: "ورود به اینترنت نیاز دارد؛ الان آفلاین هستید.", en: "Signing in needs the internet; you are offline." },
  nameTitle: { fa: "نام شما چیست؟", en: "What is your name?" },
  nameBody: { fa: "برای شخصی‌سازی برنامه. فقط روی همین دستگاه می‌ماند.", en: "To personalise the app. It stays on this device." },
  namePlaceholder: { fa: "نام", en: "Name" },
  nameContinue: { fa: "ادامه", en: "Continue" },
  deviceSpace: { fa: "این دستگاه", en: "This device" },
  navMessages: { fa: "پیام‌ها", en: "Messages" },
  navTasks: { fa: "وظایف", en: "Tasks" },
  navOverview: { fa: "نمای کلی", en: "Overview" },
  navMyDay: { fa: "روز من", en: "My day" },
  navCalendar: { fa: "تقویم", en: "Calendar" },
  navInbox: { fa: "صندوق ورودی", en: "Inbox" },
  navBrainDump: { fa: "ذهن‌ریزی", en: "Brain dump" },
  navGoals: { fa: "هدف‌ها", en: "Goals" },
  navHabits: { fa: "عادت‌ها", en: "Habits" },
  navFinance: { fa: "مالی", en: "Finance" },
  navJournal: { fa: "روزنوشت", en: "Journal" },
  navNotes: { fa: "یادداشت‌ها", en: "Notes" },
  navInsights: { fa: "بینش‌ها", en: "Insights" },
  navSettings: { fa: "تنظیمات", en: "Settings" },
  search: { fa: "جستجو", en: "Search" },
  navMore: { fa: "بخش‌های دیگر (به‌زودی)", en: "Other sections (soon)" },
  theme: { fa: "پوسته", en: "Theme" },
  themeSystem: { fa: "سیستم", en: "System" },
  themeLight: { fa: "روشن", en: "Light" },
  themeDark: { fa: "تیره", en: "Dark" },
  language: { fa: "زبان", en: "Language" },
  storage: { fa: "فضای ذخیره‌سازی", en: "Storage" },
  storageCritical: { fa: "فضای دستگاه رو به پایان است", en: "Device storage is almost full" },
  storageWarn: { fa: "فضای دستگاه کم است", en: "Device storage is getting low" },
  persisted: { fa: "ماندگار", en: "Persistent" },
  notPersisted: { fa: "ممکن است مرورگر پاک کند", en: "The browser may clear it" },
  unsavedInput: {
    fa: "این فرم هنوز ذخیره نشده است و به‌صورت خودکار ذخیره نمی‌شود. ابتدا آن را ثبت کنید.",
    en: "This form is not saved yet and cannot be saved automatically. Submit it first.",
  },
} satisfies Record<string, Pair>;

export function bt(pair: Pair, lang: BootLang): string {
  return pair[lang];
}
