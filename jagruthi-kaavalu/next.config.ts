import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  // Phase 5.1: Content-Security-Policy. Everything the app loads is same-origin (no CDN, analytics or
  // external fonts). 'unsafe-inline' scripts remain because Next.js's inline bootstrap needs them unless
  // every page is rendered with a per-request nonce (documented limitation); objects, framing, foreign
  // form targets, <base> hijacking and connections to other origins are refused. Development adds what
  // Fast Refresh needs ('unsafe-eval', websocket).
  { key: "Content-Security-Policy", value: [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${process.env.NODE_ENV === "development" ? " ws: wss:" : ""}`,
    "worker-src 'self'", "manifest-src 'self'", "media-src 'self'",
    "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
  ].join("; ") },
];

const config: NextConfig = {
  reactStrictMode: true,
  // Optional separate build directory, used by the dev-mode runtime regression test so it always
  // starts cold and never touches the .next folder of a developer's running server.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Hide the floating Next.js dev badge (it covered the bottom navigation). Compile and runtime
  // errors are still reported by the dev overlay, and Fast Refresh is unaffected.
  devIndicators: false,
  poweredByHeader: false,
  serverExternalPackages: ["postgres", "web-push"],
  // Phase 4: the security audit view moved to Platform activity. Redirect at the HTTP level (307)
  // rather than inside the page: the console streams (loading.tsx), and an in-page redirect would
  // happen client-side after the page "loaded", racing any navigation the user starts meanwhile.
  // The destination still requires a system administrator.
  async redirects() {
    return [
      { source: "/system/security", has: [{ type: "query", key: "rejected", value: "1" }], destination: "/system/activity?category=denied", permanent: false },
      { source: "/system/security", destination: "/system/activity", permanent: false },
    ];
  },
  async headers() {
    return [
      { source: "/(.*)", headers: securityHeaders },
      // Invitation links carry a secret token in the path: never send it as a Referer, never cache the page.
      { source: "/invite/:path*", headers: [{ key: "Referrer-Policy", value: "no-referrer" }, { key: "Cache-Control", value: "private, no-store" }] },
      // Verification and reset links carry tokens in the query string.
      { source: "/auth/:path*", headers: [{ key: "Referrer-Policy", value: "no-referrer" }, { key: "Cache-Control", value: "private, no-store" }] },
    ];
  },
};

export default withNextIntl(config);
