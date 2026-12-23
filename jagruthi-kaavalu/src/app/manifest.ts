import type { MetadataRoute } from "next";
/* Colours follow src/styles/tokens.css (--bg). Icons are derived from the original logo
 * (public/branding/logo-original.jpeg) on the cream background; the maskable icon keeps the
 * mark inside the 80% safe zone. The small shield in /icons/icon.svg stays the favicon because
 * the full logo's lettering is illegible at 16–48 px. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Jagruthi Kaavalu · ಜಾಗೃತಿ ಕಾವಲು", short_name: "Kaavalu", description: "Household LPG leak monitoring and gas shut-off (academic prototype).",
    id: "/app", start_url: "/app", scope: "/", display: "standalone", background_color: "#F5F0E4", theme_color: "#F5F0E4", orientation: "portrait",
    lang: "en-IN", categories: ["utilities", "lifestyle"],
    icons: [
      { src: "/pwa/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/pwa/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/pwa/maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/pwa/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
