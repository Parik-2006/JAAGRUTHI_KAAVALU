"use client";
import { useCallback, useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { HelpCircle } from "lucide-react";
import type { Driver } from "driver.js";
import "driver.js/dist/driver.css";
import { api } from "@/lib/client/api";

export const EMERGENCY_EVENT = "jk:emergency";
const TOUR_START = "jk:tour-start";

/**
 * Page-specific spotlight walkthrough (driver.js, MIT). Steps target elements marked
 * data-tour="<key>-<n>"; missing targets fall back to a centred card. Tours never block
 * the page and are torn down immediately when an emergency alert appears.
 */
export function Tour({ tourKey, completed, autoStart = true }: { tourKey: string; completed: boolean; autoStart?: boolean }) {
  const t = useTranslations("tour");
  const tc = useTranslations("common");
  const ref = useRef<Driver | null>(null);

  const start = useCallback(async () => {
    // Never over an emergency: neither while the emergency screen is open nor while a genuine incident is
    // unresolved (screen minimised to its banner). A tour can be replayed afterwards.
    if (document.querySelector("[data-emergency-open='true']") || document.documentElement.dataset.emergency === "active") return;
    const { driver } = await import("driver.js");
    const raw = t.raw(tourKey) as { t: string; d: string }[];
    let step = 0;
    const steps = raw.map((s, i) => {
      const el = document.querySelector(`[data-tour='${tourKey}-${i}']`);
      return { element: el ?? undefined, popover: { title: s.t, description: s.d } };
    });
    // keyboard users return to where they were (usually the "Show tour" button) when the tour ends
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const reduce = document.documentElement.classList.contains("reduce-motion") || matchMedia("(prefers-reduced-motion: reduce)").matches;
    const d = driver({
      steps, showProgress: true, animate: !reduce, smoothScroll: !reduce, allowClose: true, overlayOpacity: 0.5, stagePadding: 8, stageRadius: 20, popoverOffset: 12,
      // Tapping outside the highlighted area ends the tour at once, so nothing (including the
      // shut-off button) is ever more than one tap away. The highlighted element stays usable.
      overlayClickBehavior: "close", disableActiveInteraction: false, showButtons: ["next", "previous", "close"], overlayColor: "#1d221b",
      popoverClass: "jk-tour", nextBtnText: t("next"), prevBtnText: t("prev"), doneBtnText: t("done"),
      progressText: t.raw("progress") as string,
      onHighlighted: () => { step = d.getActiveIndex() ?? step; },
      // Closing or skipping counts as seen, so the tour does not reappear uninvited. It can be replayed any time.
      onDestroyed: () => {
        api("/api/me/tutorials", { body: { tour: tourKey, step, completed: true } }).catch(() => {});
        ref.current = null;
        if (opener?.isConnected) opener.focus({ preventScroll: true });
      },
    });
    ref.current = d;
    d.drive();
  }, [t, tourKey]);

  useEffect(() => {
    const stop = () => ref.current?.destroy();
    const onStart = (e: Event) => { if ((e as CustomEvent).detail === tourKey) start(); };
    window.addEventListener(EMERGENCY_EVENT, stop);
    window.addEventListener(TOUR_START, onStart);
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (autoStart && !completed) timer = setTimeout(start, 700);
    return () => { window.removeEventListener(EMERGENCY_EVENT, stop); window.removeEventListener(TOUR_START, onStart); if (timer) clearTimeout(timer); ref.current?.destroy(); };
  }, [autoStart, completed, start, tourKey]);

  return (
    <button type="button" onClick={start} className="btn btn-soft btn-sm rounded-full px-3" aria-label={tc("showTour")}>
      <HelpCircle size={18} aria-hidden /> <span className="hidden sm:inline">{tc("showTour")}</span>
    </button>
  );
}

export function startTour(key: string) { window.dispatchEvent(new CustomEvent(TOUR_START, { detail: key })); }
