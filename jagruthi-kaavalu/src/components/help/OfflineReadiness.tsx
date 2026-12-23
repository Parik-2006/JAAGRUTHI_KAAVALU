"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { CloudOff, CheckCircle2, HelpCircle } from "lucide-react";
import { OFFLINE_CACHE } from "@/lib/client/offline";

/** Whether the offline safety guide is actually stored on this phone (checked in the Cache Storage the
 *  service worker fills), not merely whether the browser could store it. */
export function OfflineReadiness() {
  const t = useTranslations("p5.help");
  const [state, setState] = useState<"checking" | "ready" | "not_ready" | "unsupported">("checking");
  useEffect(() => {
    if (!("caches" in window) || !("serviceWorker" in navigator)) { setState("unsupported"); return; }
    caches.open(OFFLINE_CACHE).then((c) => c.match("/offline")).then((r) => setState(r ? "ready" : "not_ready")).catch(() => setState("not_ready"));
  }, []);
  const Icon = state === "ready" ? CheckCircle2 : state === "unsupported" ? HelpCircle : CloudOff;
  return (
    <div className="flex items-start gap-3" data-testid="offline-readiness" data-state={state}>
      <Icon size={22} className={`mt-0.5 shrink-0 ${state === "ready" ? "text-accent" : "text-ink-2"}`} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-sm" aria-live="polite">{state === "checking" ? "…" : state === "ready" ? t("offlineReady") : state === "unsupported" ? t("offlineUnsupported") : t("offlineNotReady")}</p>
        <Link href="/offline" className="btn btn-secondary btn-sm mt-2">{t("offlineOpen")}</Link>
      </div>
    </div>
  );
}
