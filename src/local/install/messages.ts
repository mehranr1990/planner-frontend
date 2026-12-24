// Own bilingual strings for the install / offline-readiness UI (not the global catalogue).
export type InstallLang = "fa" | "en";

export type StepKey =
  | "androidPrompt"
  | "androidMenu"
  | "iosShare"
  | "iosAddToHome"
  | "iosConfirm"
  | "iosOpenSafari"
  | "desktopIcon"
  | "desktopMenu"
  | "safariDock"
  | "firefoxNone"
  | "genericMenu";

export type OfflineStateKey = "not-ready" | "preparing" | "ready" | "update-waiting";

export interface InstallMessages {
  installTitle: string;
  installedTitle: string;
  installedBody: string;
  installButton: string;
  installPrompting: string;
  iosPushNote: string;
  noInstallNote: string;
  steps: Record<StepKey, string>;
  offlineTitle: string;
  offlineState: Record<OfflineStateKey, string>;
  offlineUnsupported: string;
  offlineProgress: (cached: number, expected: number) => string;
}

export const installMessages: Record<InstallLang, InstallMessages> = {
  fa: {
    installTitle: "نصب برنامه",
    installedTitle: "برنامه نصب شده است",
    installedBody: "شما از نسخهٔ نصب‌شده استفاده می‌کنید.",
    installButton: "نصب برنامه",
    installPrompting: "در حال نمایش پنجرهٔ نصب…",
    iosPushNote: "در iPhone و iPad، اعلان‌ها فقط وقتی کار می‌کنند که برنامه از طریق «افزودن به صفحهٔ اصلی» نصب شده و از آیکون صفحهٔ اصلی باز شود.",
    noInstallNote: "این مرورگر نصب برنامه را پشتیبانی نمی‌کند؛ می‌توانید از همین صفحه به‌صورت عادی استفاده کنید.",
    steps: {
      androidPrompt: "روی «نصب برنامه» بزنید و در پنجرهٔ مرورگر تأیید کنید.",
      androidMenu: "منوی مرورگر (⋮) را باز کنید و «نصب برنامه» یا «افزودن به صفحهٔ اصلی» را بزنید.",
      iosShare: "در Safari دکمهٔ اشتراک‌گذاری (مربع با فلش رو به بالا) را بزنید.",
      iosAddToHome: "«Add to Home Screen» (افزودن به صفحهٔ اصلی) را انتخاب کنید.",
      iosConfirm: "«Add» را بزنید و سپس برنامه را از آیکون صفحهٔ اصلی باز کنید.",
      iosOpenSafari: "این صفحه را در Safari باز کنید (از منوی مرورگر درون‌برنامه‌ای «Open in Safari» را بزنید)؛ نصب فقط از Safari ممکن است.",
      desktopIcon: "در نوار آدرس روی آیکون نصب کلیک کنید و «Install» را بزنید.",
      desktopMenu: "اگر آیکون نصب دیده نمی‌شود، از منوی مرورگر «Install Planner» یا «Save and share › Install page as app» را انتخاب کنید.",
      safariDock: "در Safari از منوی File گزینهٔ «Add to Dock» را بزنید.",
      firefoxNone: "Firefox روی رایانه نصب برنامه ندارد. برای نصب از Chrome یا Edge استفاده کنید.",
      genericMenu: "از منوی مرورگر دنبال گزینهٔ «نصب» یا «افزودن به صفحهٔ اصلی» بگردید.",
    },
    offlineTitle: "آمادگی کار بدون اینترنت",
    offlineState: {
      "not-ready": "هنوز آماده نیست",
      preparing: "در حال آماده‌سازی…",
      ready: "آماده؛ بدون اینترنت هم باز می‌شود",
      "update-waiting": "نسخهٔ تازه آماده است",
    },
    offlineUnsupported: "این مرورگر کار بدون اینترنت را پشتیبانی نمی‌کند.",
    offlineProgress: (c, e) => `${c.toLocaleString("fa-IR")} از ${e.toLocaleString("fa-IR")} فایل`,
  },
  en: {
    installTitle: "Install the app",
    installedTitle: "App installed",
    installedBody: "You are using the installed version.",
    installButton: "Install app",
    installPrompting: "Showing the install dialog…",
    iosPushNote: "On iPhone and iPad, notifications only work when the app is installed with Add to Home Screen and opened from the Home Screen icon.",
    noInstallNote: "This browser cannot install the app; you can keep using it from this page.",
    steps: {
      androidPrompt: "Tap Install app and confirm in the browser dialog.",
      androidMenu: "Open the browser menu (⋮) and tap Install app or Add to Home screen.",
      iosShare: "In Safari, tap the Share button (square with an up arrow).",
      iosAddToHome: "Choose Add to Home Screen.",
      iosConfirm: "Tap Add, then open the app from its Home Screen icon.",
      iosOpenSafari: "Open this page in Safari (use Open in Safari in the in-app browser menu); installing only works from Safari.",
      desktopIcon: "Click the install icon in the address bar, then Install.",
      desktopMenu: "If there is no icon, use the browser menu: Install Planner, or Save and share > Install page as app.",
      safariDock: "In Safari, choose File > Add to Dock.",
      firefoxNone: "Firefox on desktop cannot install web apps. Use Chrome or Edge to install.",
      genericMenu: "Look for Install or Add to Home screen in the browser menu.",
    },
    offlineTitle: "Offline readiness",
    offlineState: {
      "not-ready": "Not ready yet",
      preparing: "Getting ready…",
      ready: "Ready; opens without a connection",
      "update-waiting": "A new version is ready",
    },
    offlineUnsupported: "This browser does not support working offline.",
    offlineProgress: (c, e) => `${c} of ${e} files`,
  },
};

export const isRtl = (lang: InstallLang) => lang === "fa";
