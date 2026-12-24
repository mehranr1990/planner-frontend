import type { Metadata, Viewport } from "next";
import { Urbanist, Vazirmatn } from "next/font/google";
import { LOCAL_BOOT_SCRIPT } from "@/local/boot/boot-script";
import "@/styles/globals.css";

/*
 * The local root layout (P13): a second root, so the local shell never loads the online root's cookie-driven
 * layout, providers or AuthGate. It uses no request APIs (no cookies/headers/getTranslations) and does not
 * set `instant = false`, so everything under it prerenders statically. <html lang dir data-theme> start at the
 * fa/light defaults and the inline script corrects them from localStorage before first paint.
 */
const urbanist = Urbanist({ subsets: ["latin"], variable: "--font-urbanist", display: "swap" });
const vazirmatn = Vazirmatn({ subsets: ["arabic", "latin"], variable: "--font-vazirmatn", display: "swap" });

export const metadata: Metadata = {
  title: "Mehran Planner",
  robots: { index: false },
  appleWebApp: { capable: true, title: "Planner", statusBarStyle: "default" },
  icons: { apple: "/icons/apple-touch-icon.png" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F4F6F3" },
    { media: "(prefers-color-scheme: dark)", color: "#121412" },
  ],
};

export default function LocalRootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fa" dir="rtl" data-theme="light" suppressHydrationWarning className={`${urbanist.variable} ${vazirmatn.variable}`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: LOCAL_BOOT_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
