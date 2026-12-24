// Own strings: the local tree does not load the global next-intl catalogue.
export type UpdateLocale = "fa" | "en";

export type Pair = { fa: string; en: string };

export const updateMessages = {
  available: { fa: "نسخه جدید آماده است", en: "A new version is ready" },
  updateNow: { fa: "به‌روزرسانی", en: "Update" },
  later: { fa: "بعداً", en: "Later" },
  applying: { fa: "در حال به‌روزرسانی…", en: "Updating…" },
  needsSaveTitle: { fa: "ابتدا کار خود را ذخیره کنید", en: "Save your work first" },
  needsSaveBody: {
    fa: "برای حفظ اطلاعات، صفحه خودکار بارگذاری نمی‌شود. پس از ذخیره دوباره به‌روزرسانی را بزنید.",
    en: "The page will not reload on its own so nothing is lost. Save, then press Update again.",
  },
  timerActive: { fa: "تایمر فعال است", en: "A timer is running" },
  saveFailed: { fa: "ذخیره نشد", en: "Could not be saved" },
  retry: { fa: "تلاش دوباره", en: "Try again" },
  errorTitle: { fa: "به‌روزرسانی انجام نشد", en: "The update failed" },
  appliedReload: {
    fa: "نسخه جدید در تب دیگری فعال شد. برای استفاده از آن صفحه را دوباره بارگذاری کنید.",
    en: "A new version was activated in another tab. Reload this page to use it.",
  },
  reloadRequiredTitle: { fa: "بارگذاری دوباره لازم است", en: "Reload required" },
  reload: { fa: "بارگذاری دوباره", en: "Reload" },
  reason: {
    "new-version": {
      fa: "نسخه جدیدی فعال شده است. تا بارگذاری دوباره، نوشتن در این تب متوقف است.",
      en: "A new version is active. Saving is paused in this tab until you reload.",
    },
    "db-upgraded": {
      fa: "پایگاه داده محلی در تب دیگری ارتقا یافت. تا بارگذاری دوباره، نوشتن در این تب متوقف است.",
      en: "The local database was upgraded in another tab. Saving is paused here until you reload.",
    },
    "db-closed": {
      fa: "اتصال به پایگاه داده محلی بسته شد. تا بارگذاری دوباره، نوشتن در این تب متوقف است.",
      en: "The local database connection was closed. Saving is paused here until you reload.",
    },
  },
  versionLabel: { fa: "نسخه", en: "Version" },
} satisfies Record<string, Pair | Record<string, Pair>>;

export function t(pair: Pair, locale: UpdateLocale): string {
  return pair[locale];
}
