// Bilingual strings of the account notices (same shape as boot/messages.ts; the global catalogue is not loaded in the local tree).
// Persian is AI-written and needs a human review.
import type { BootLang } from "../boot/messages";

type Pair = { fa: string; en: string };
export const accountMessages = {
  transitionTitle: { fa: "حساب شما باز شد و داده‌های این دستگاه جدا ماندند", en: "Your account opened; this device's data stayed separate" },
  transitionBody: {
    fa: "چیزی کپی، ادغام یا بارگذاری نشد. داده‌های بدون حساب این دستگاه همان‌جا که بودند سالم‌اند و با «استفاده از داده‌های دستگاه» دوباره باز می‌شوند. پیوند دادن آن‌ها به حساب بعداً و فقط با انتخاب خودتان انجام می‌شود.",
    en: "Nothing was copied, merged or uploaded. Your no-account data on this device is still where it was and reopens with \"Use device data\". Linking it to an account is a later step you choose explicitly.",
  },
  transitionTitleAccount: { fa: "حساب دیگری باز شد و داده‌های قبلی جدا ماندند", en: "Another account opened; the previous data stayed separate" },
  transitionBodyAccount: {
    fa: "چیزی کپی، ادغام یا بارگذاری نشد. داده‌های قبلی روی این دستگاه دست‌نخورده‌اند و هر حساب داده‌های جدای خودش را دارد.",
    en: "Nothing was copied, merged or uploaded. The previous data on this device is untouched; each account has its own separate data.",
  },
  dismiss: { fa: "متوجه شدم", en: "Got it" },
  mismatchTitle: { fa: "حساب دیگری وارد شده است", en: "A different account is signed in" },
  mismatchBody: {
    fa: "این صفحه همچنان داده‌های قبلی را نشان می‌دهد و خودکار عوض نمی‌شود. هر حساب داده‌های جدای خودش را دارد.",
    en: "This page keeps showing the data it opened with and will not switch by itself. Each account has its own separate data.",
  },
  openAccountData: { fa: "باز کردن داده‌های این حساب", en: "Open this account's data" },
  keepCurrent: { fa: "ادامه با داده‌های فعلی", en: "Keep what is open" },
  signedOutTitle: { fa: "از حساب خارج شده‌اید", en: "You are signed out" },
  signedOutBody: {
    fa: "داده‌های این دستگاه تغییری نکرده‌اند و کار با برنامه ادامه دارد.",
    en: "Your data on this device is unchanged and the app keeps working.",
  },
  signIn: { fa: "ورود", en: "Sign in" },
  statusTitle: { fa: "حساب و داده‌های این دستگاه", en: "Account and this device's data" },
  account: { fa: "حساب", en: "Account" },
  dataShown: { fa: "داده‌های باز", en: "Data shown" },
  mode: { fa: "حالت", en: "Mode" },
  accountSignedIn: { fa: "وارد شده", en: "Signed in" },
  accountSignedOut: { fa: "خارج شده", en: "Signed out" },
  accountUnknown: { fa: "وضعیت ورود بررسی نشد (آفلاین یا سرور در دسترس نیست)", en: "Sign-in state could not be checked (offline or server unavailable)" },
  accountChecking: { fa: "در حال بررسی…", en: "Checking…" },
  expiredByClock: { fa: "نشست منقضی شده است", en: "The session has expired" },
  dataDevice: { fa: "داده‌های این دستگاه (بدون حساب)", en: "This device's data (no account)" },
  dataAccount: { fa: "داده‌های جدای یک حساب روی این دستگاه", en: "A separate account's data on this device" },
  modeNoAccount: { fa: "بدون حساب، فقط روی این دستگاه", en: "No account, this device only" },
  modeSyncOff: { fa: "حساب با همگام‌سازی خاموش: چیزی بارگذاری نمی‌شود", en: "Account with Sync off: nothing is uploaded" },
  modeSyncOn: { fa: "همگام‌سازی روشن", en: "Sync on" },
  signedInNoUpload: {
    fa: "ورود به حساب اجازهٔ بارگذاری داده‌ها نیست و همگام‌سازی را روشن نمی‌کند.",
    en: "Signing in is not permission to upload and does not turn Sync on.",
  },
  separateNote: {
    fa: "داده‌های بدون حساب و داده‌های هر حساب جدا می‌مانند. پیوند دادن یا ادغام فقط وقتی انجام می‌شود که خودتان همگام‌سازی را روشن کنید.",
    en: "No-account data and each account's data stay separate. Linking or merging happens only if you turn Sync on.",
  },
  useDeviceData: { fa: "استفاده از داده‌های دستگاه", en: "Use device data" },
  signOut: { fa: "خروج از حساب", en: "Sign out" },
  signOutFailed: { fa: "خروج انجام نشد؛ سرور در دسترس نیست. هنوز وارد شده‌اید.", en: "Could not sign out: the server is unavailable. You are still signed in." },
  recheck: { fa: "بررسی دوباره", en: "Check again" },
} satisfies Record<string, Pair>;

export type AccountMessage = keyof typeof accountMessages;
export const at = (key: AccountMessage, lang: BootLang): string => accountMessages[key][lang];
