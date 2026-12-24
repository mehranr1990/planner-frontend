import type { Metadata, Viewport } from "next";
import { Urbanist, Vazirmatn } from "next/font/google";
import { getTranslations } from "next-intl/server";
import { getRequestPlannerSettings } from "@/features/planner-settings/request-planner-settings";
import { getRequestPreferences } from "@/features/preferences/request-preferences";
import { Providers } from "./providers";
import "@/styles/globals.css";

/*
 * <html lang dir> depends on the preferences cookie, and an <html> attribute
 * cannot sit inside <Suspense>. This allows the root to block on the request
 * (the documented Cache Components pattern for request-driven <html>
 * attributes); it also turns off static-shell validation app-wide.
 */
export const instant = false;

const urbanist = Urbanist({
  subsets: ["latin"],
  variable: "--font-urbanist",
  display: "swap",
});

const vazirmatn = Vazirmatn({
  subsets: ["arabic", "latin"],
  variable: "--font-vazirmatn",
  display: "swap",
});

/** Title and description in the UI language (the preferences cookie, like <html lang>). */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Home.meta");
  const name = t("title");
  return {
    title: { default: name, template: `%s · ${name}` },
    description: t("description"),
    // iOS "Add to Home Screen": standalone launch and its own icon (it ignores manifest icons).
    appleWebApp: { capable: true, title: "Planner", statusBarStyle: "default" },
    icons: { apple: "/icons/apple-touch-icon.png" },
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Lets the mobile shell pad for the notch / home indicator (--safe-*).
  viewportFit: "cover",
  // Android Chrome: the on-screen keyboard shrinks the layout viewport, so
  // dvh-sized sheets and dialogs stay above it with the focused field visible.
  // Pinch-zoom stays enabled (no maximum-scale / user-scalable).
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F4F6F3" },
    { media: "(prefers-color-scheme: dark)", color: "#121412" },
  ],
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // Planner settings ride along, so the rail and hidden-module pages are right on the first byte.
  const [preferences, plannerSettings] = await Promise.all([getRequestPreferences(), getRequestPlannerSettings()]);

  return (
    // suppressHydrationWarning: next-themes sets data-theme before hydration.
    <html
      lang={preferences.locale}
      dir={preferences.direction}
      suppressHydrationWarning
      className={`${urbanist.variable} ${vazirmatn.variable}`}
    >
      <body>
        <Providers preferences={preferences} plannerSettings={plannerSettings}>
          {children}
        </Providers>
      </body>
    </html>
  );
}
