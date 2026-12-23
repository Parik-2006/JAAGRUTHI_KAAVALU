"use client";
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { WifiOff } from "lucide-react";
import { captureInstallPrompt } from "@/lib/client/install";

/** Registers the service worker (offline shell + push) and shows an offline banner.
 *  In development the worker is never registered, and any worker left behind by an earlier
 *  `next start` on the same origin is removed together with its caches, so stale cached
 *  chunks cannot hide live UI changes during `npm run dev`. */
export function Pwa() {
  const t = useTranslations("common");
  const [offline, setOffline] = useState(false);
  useEffect(() => captureInstallPrompt(), []);
  useEffect(() => {
    if ("serviceWorker" in navigator) {
      if (process.env.NODE_ENV === "production") navigator.serviceWorker.register("/sw.js").catch(() => {});
      else {
        navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())).catch(() => {});
        if ("caches" in window) caches.keys().then((ks) => ks.filter((k) => k.startsWith("jk-shell")).forEach((k) => caches.delete(k))).catch(() => {});
      }
    }
    const set = () => setOffline(!navigator.onLine);
    set();
    window.addEventListener("online", set); window.addEventListener("offline", set);
    return () => { window.removeEventListener("online", set); window.removeEventListener("offline", set); };
  }, []);
  if (!offline) return null;
  return (
    <div role="status" className="relative flex items-center justify-center gap-2 bg-warn px-3 py-2 text-sm font-medium text-white" style={{ paddingTop: "calc(var(--safe-top) + .5rem)" }}>
      <WifiOff size={16} aria-hidden />{t("offlineBanner")}
    </div>
  );
}
