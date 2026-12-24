// Pure install-guidance model: user agent in, platform steps out. No DOM access.
import type { StepKey } from "./messages";

export type InstallPlatform = "android-chromium" | "android-firefox" | "ios-safari" | "ios-other" | "desktop-chromium" | "desktop-firefox" | "desktop-safari" | "other";

export interface InstallGuidance {
  platform: InstallPlatform;
  installed: boolean;
  /** "prompt": a captured beforeinstallprompt can install; "manual": follow steps; "none": cannot install. */
  method: "prompt" | "manual" | "none";
  steps: StepKey[];
  /** iOS: Web Push only reaches the Home-Screen app, so say so next to the steps. */
  pushNeedsHomeScreen: boolean;
}

export interface GuidanceContext {
  /** display-mode: standalone (or navigator.standalone). */
  standalone?: boolean;
  /** A beforeinstallprompt event is currently captured. */
  canPrompt?: boolean;
  /** navigator.maxTouchPoints; distinguishes iPadOS (reports as a Mac) from a Mac. */
  touchPoints?: number;
}

const IN_APP = /FBAN|FBAV|Instagram|Line\/|MicroMessenger|Telegram|Snapchat|GSA\/|; wv\)/i;

export function detectPlatform(ua: string, touchPoints = 0): InstallPlatform {
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
  if (ios) {
    const otherEngine = /CriOS|FxiOS|EdgiOS|OPiOS|OPT\//.test(ua);
    return /Safari\//.test(ua) && !otherEngine && !IN_APP.test(ua) ? "ios-safari" : "ios-other";
  }
  if (/Android/.test(ua)) {
    if (/Firefox\//.test(ua)) return "android-firefox";
    return /Chrome\/|SamsungBrowser|EdgA|OPR\//.test(ua) ? "android-chromium" : "other";
  }
  if (/Firefox\//.test(ua)) return "desktop-firefox";
  if (/Edg\/|Chrome\/|OPR\//.test(ua)) return "desktop-chromium";
  if (/Safari\//.test(ua) && /Macintosh/.test(ua)) return "desktop-safari";
  return "other";
}

export function getInstallGuidance(userAgent: string, ctx: GuidanceContext = {}): InstallGuidance {
  const platform = detectPlatform(userAgent, ctx.touchPoints);
  const ios = platform === "ios-safari" || platform === "ios-other";
  const installed = ctx.standalone === true;
  const base = { platform, installed, pushNeedsHomeScreen: ios };
  if (installed) return { ...base, method: "none", steps: [] };
  switch (platform) {
    case "android-chromium":
      return ctx.canPrompt ? { ...base, method: "prompt", steps: ["androidPrompt"] } : { ...base, method: "manual", steps: ["androidMenu"] };
    case "android-firefox":
      return { ...base, method: "manual", steps: ["androidMenu"] };
    case "ios-safari":
      return { ...base, method: "manual", steps: ["iosShare", "iosAddToHome", "iosConfirm"] };
    case "ios-other":
      return { ...base, method: "manual", steps: ["iosOpenSafari"] };
    case "desktop-chromium":
      return ctx.canPrompt ? { ...base, method: "prompt", steps: ["desktopIcon"] } : { ...base, method: "manual", steps: ["desktopIcon", "desktopMenu"] };
    case "desktop-safari":
      return { ...base, method: "manual", steps: ["safariDock"] };
    case "desktop-firefox":
      return { ...base, method: "none", steps: ["firefoxNone"] };
    default:
      return { ...base, method: "manual", steps: ["genericMenu"] };
  }
}
