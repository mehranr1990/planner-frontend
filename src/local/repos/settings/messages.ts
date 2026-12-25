// Own strings (honest local-mode notes). The catalogue has no copy for "this needs an account / server".
export type SettingsLocale = "fa" | "en";
export type Pair = { fa: string; en: string };

export const settingsMessages = {
  channelsNote: {
    fa: "ایمیل و اعلان فشاری بدون حساب و سرور ممکن نیست؛ در حالت محلی فقط اعلان داخل برنامه کار می‌کند و فقط وقتی برنامه باز است نمایش داده می‌شود.",
    en: "Email and push need an account and a server. In local mode only in-app notifications work, and only while the app is open.",
  },
  pushRefused: {
    fa: "ثبت دستگاه اعلان فشاری بدون حساب و سرور ممکن نیست.",
    en: "Push devices need an account and a server.",
  },
  channelRefused: {
    fa: "این کانال بدون حساب و سرور ممکن نیست.",
    en: "This channel needs an account and a server.",
  },
  modulesRefused: {
    fa: "تنظیم بر اساس بخش فقط برای حساب آنلاین است.",
    en: "Per-area switches need an account and a server.",
  },
  reopenRefused: {
    fa: "فعال‌سازی دوباره یادآور پس از بازگشایی کار هنوز به‌صورت محلی پشتیبانی نمی‌شود.",
    en: "Re-delivering a reminder when its task is reopened is not supported locally yet.",
  },
  retentionTitle: { fa: "نگهداری داده", en: "Data retention" },
  retentionNote: {
    fa: "سیاست نگهداری (مهلت حذف حساب، انقضای پشتیبان، قوانین بازیابی) را سرور اعمال می‌کند و بدون حساب وجود ندارد. داده‌های این دستگاه تا زمانی که خودتان حذف کنید می‌مانند. پشتیبان‌گیری و خروجی داده در فاز P16 می‌آید.",
    en: "Retention rules (account deletion grace, backup expiry, recovery windows) are applied by the server and do not exist without an account. Data on this device stays until you delete it. Backup and data export arrive in P16.",
  },
  communicationsTitle: { fa: "پیام‌ها و اعلان‌های سیستمی", en: "Communications" },
  communicationsNote: {
    fa: "پیام‌های سیستمی، مستقیم، گروهی و عمومی از سرور و کاربران دیگر می‌رسند؛ بدون حساب و سرور وجود ندارند. تنظیم ترجیح‌های آن‌ها هم فقط برای حساب آنلاین است.",
    en: "System, direct, group and global messages come from the server and other people; they do not exist without an account and a server. Their preferences are online-only too.",
  },
  testTitle: { fa: "اعلان آزمایشی", en: "Test notification" },
  testHelp: {
    fa: "یک اعلان آزمایشی داخل برنامه می‌سازد و زیر زنگ اعلان‌ها نمایش داده می‌شود. ارسال بیرونی انجام نمی‌شود.",
    en: "Creates an in-app test notification under the bell. Nothing is sent outside this device.",
  },
  testSend: { fa: "ارسال آزمایشی", en: "Send test" },
  testDone: { fa: "اعلان آزمایشی ساخته شد.", en: "Test notification created." },
  testBody: { fa: "اعلان آزمایشی داخل برنامه", en: "In-app test notification" },
  testOff: {
    fa: "اعلان داخل برنامه خاموش است؛ ابتدا آن را روشن کنید.",
    en: "In-app notifications are off; turn them on first.",
  },
  extrasTitle: { fa: "تنظیمات محلی دستگاه", en: "Local device settings" },
  accountNote: {
    fa: "حساب، حذف حساب و خروجی/پشتیبان داده در حالت محلی در دسترس نیست؛ پشتیبان‌گیری و خروجی در فاز P16 می‌آید.",
    en: "Account, account deletion and data export/backup are not available in local mode; backup and export arrive in P16.",
  },
} as const satisfies Record<string, Pair>;
