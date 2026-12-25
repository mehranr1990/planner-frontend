// Own strings (the local tree does not load the global next-intl catalogue). Same list as LIMITATIONS.md.
export type HabitsLocale = "fa" | "en";
export type Pair = { fa: string; en: string };

export const habitsMessages = {
  limitationOpenOnly: {
    fa: "یادآورها فقط وقتی برنامه یا مرورگر باز است نمایش داده می‌شوند.",
    en: "Reminders only appear while the app or browser is open.",
  },
  limitationNoBackground: {
    fa: "اگر برنامه بسته باشد، یادآور در زمان مقرر اعلان نمی‌شود؛ هنگام باز کردن دوباره، یادآورهای از دست‌رفته نشان داده می‌شوند.",
    en: "If the app is closed, nothing fires at the planned time; missed reminders are shown the next time you open it.",
  },
  limitationNoOtherChannels: {
    fa: "ایمیل و اعلان فشاری بدون حساب و سرور ممکن نیست؛ فقط یادآور داخل برنامه کار می‌کند.",
    en: "Email and push need an account and a server; only in-app reminders work here.",
  },
  limitationDevice: {
    fa: "نشان «دیده شد» فقط روی همین دستگاه ذخیره می‌شود.",
    en: "“Shown” marks are kept on this device only.",
  },
  dueTitle: { fa: "یادآور", en: "Reminder" },
  missed: { fa: "از دست رفته", en: "Missed" },
  habitDue: { fa: "عادت امروز", en: "Habit for today" },
  dismiss: { fa: "متوجه شدم", en: "Got it" },
} as const satisfies Record<string, Pair>;
