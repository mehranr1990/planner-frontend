import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

// Resolves ./src/i18n/request.ts (cookie-based locale, no locale routing).
const withNextIntl = createNextIntlPlugin();

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // Acceptance builds keep Version A and B side by side (P13_DIST=.next-A / .next-B); default is Next's own .next.
  distDir: process.env.P13_DIST || ".next",
  // `next dev` opened from a phone on the LAN (http://192.168.x.x:port): without this, Next blocks
  // its dev resources for that origin and the page never becomes fully interactive. Dev only.
  allowedDevOrigins: ["192.168.*.*", "10.*.*.*"],
  partialPrefetching: true,
  // P13 local-first: every /local/** URL is answered by the one static local entry (src/app/(local)); the client
  // route table picks the screen. With NEXT_PUBLIC_LOCAL_TAKEOVER=1 at build time the real /personal/** and
  // /projects/** URLs are served by it too (beforeFiles: it must win over the online pages). Default off.
  async rewrites() {
    const takeover = process.env.NEXT_PUBLIC_LOCAL_TAKEOVER === "1";
    return {
      beforeFiles: takeover
        ? [
            { source: "/personal/:path*", destination: "/local-entry" },
            { source: "/projects/:path*", destination: "/local-entry" },
          ]
        : [],
      afterFiles: [{ source: "/local/:path*", destination: "/local-entry" }],
      fallback: [],
    };
  },
  // The push-only service worker: always revalidated, never broader than the site.
  async headers() {
    return [
      {
        // Generated precache manifest: identity of the local build; must never be served stale.
        source: "/local-precache.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
        ],
      },
      {
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'" },
        ],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default withNextIntl(nextConfig);
