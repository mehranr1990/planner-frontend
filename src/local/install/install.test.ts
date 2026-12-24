import { describe, expect, it } from "vitest";
import { detectPlatform, getInstallGuidance } from "./guidance";
import { computeReadiness } from "./readiness";
import { installMessages } from "./messages";

const UA = {
  androidChrome: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36",
  androidFirefox: "Mozilla/5.0 (Android 14; Mobile; rv:127.0) Gecko/127.0 Firefox/127.0",
  iosSafari: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  iosChrome: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.0.0 Mobile/15E148 Safari/604.1",
  iosInstagram: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 330.0",
  macSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
  desktopChrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  desktopEdge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0",
  desktopFirefox: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:127.0) Gecko/20100101 Firefox/127.0",
};

describe("getInstallGuidance", () => {
  it("Android Chrome uses the captured prompt, else the menu", () => {
    expect(getInstallGuidance(UA.androidChrome, { canPrompt: true })).toMatchObject({ platform: "android-chromium", method: "prompt", steps: ["androidPrompt"] });
    expect(getInstallGuidance(UA.androidChrome)).toMatchObject({ method: "manual", steps: ["androidMenu"] });
  });
  it("iOS Safari gives Share -> Add to Home Screen and flags push", () => {
    const g = getInstallGuidance(UA.iosSafari);
    expect(g).toMatchObject({ platform: "ios-safari", method: "manual", steps: ["iosShare", "iosAddToHome", "iosConfirm"], pushNeedsHomeScreen: true });
    expect(installMessages.en.iosPushNote).toMatch(/Home Screen/);
  });
  it("iOS non-Safari engines and in-app browsers are told to open Safari", () => {
    expect(getInstallGuidance(UA.iosChrome).steps).toEqual(["iosOpenSafari"]);
    expect(getInstallGuidance(UA.iosInstagram).steps).toEqual(["iosOpenSafari"]);
  });
  it("iPadOS posing as a Mac is detected through touch points", () => {
    expect(detectPlatform(UA.macSafari, 5)).toBe("ios-safari");
    expect(detectPlatform(UA.macSafari, 0)).toBe("desktop-safari");
  });
  it("desktop Chrome/Edge show the install icon; Firefox cannot install", () => {
    expect(getInstallGuidance(UA.desktopChrome).steps).toEqual(["desktopIcon", "desktopMenu"]);
    expect(getInstallGuidance(UA.desktopEdge, { canPrompt: true }).method).toBe("prompt");
    expect(getInstallGuidance(UA.desktopFirefox)).toMatchObject({ platform: "desktop-firefox", method: "none", steps: ["firefoxNone"] });
    expect(getInstallGuidance(UA.androidFirefox).platform).toBe("android-firefox");
  });
  it("an installed (standalone) app needs no steps", () => {
    expect(getInstallGuidance(UA.iosSafari, { standalone: true })).toMatchObject({ installed: true, method: "none", steps: [] });
  });
  it("every step key has Persian and English text", () => {
    for (const lang of ["fa", "en"] as const) for (const text of Object.values(installMessages[lang].steps)) expect(text.length).toBeGreaterThan(5);
  });
});

describe("computeReadiness", () => {
  const base = { supported: true, hasLocalWorker: true, installing: false, waiting: false, cachedAssets: 10, expectedAssets: 10 };
  it("covers the four states", () => {
    expect(computeReadiness({ ...base, supported: false })).toBe("not-ready");
    expect(computeReadiness({ ...base, hasLocalWorker: false })).toBe("not-ready");
    expect(computeReadiness({ ...base, hasLocalWorker: false, installing: true })).toBe("preparing");
    expect(computeReadiness({ ...base, cachedAssets: 4 })).toBe("preparing");
    expect(computeReadiness({ ...base, expectedAssets: 0 })).toBe("preparing");
    expect(computeReadiness(base)).toBe("ready");
    expect(computeReadiness({ ...base, cachedAssets: 12 })).toBe("ready");
    expect(computeReadiness({ ...base, waiting: true })).toBe("update-waiting");
  });
});
