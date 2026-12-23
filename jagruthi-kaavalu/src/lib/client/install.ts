"use client";
/* PWA installation (P5-18). The browser fires `beforeinstallprompt` once, early; Pwa.tsx (mounted in the
 * root layout) captures it here so the Profile page can offer an install button later. Nothing is shown
 * automatically and nothing is forced. */
type PromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };
let deferred: PromptEvent | null = null;
const listeners = new Set<() => void>();

export function captureInstallPrompt() {
  const onPrompt = (e: Event) => { e.preventDefault(); deferred = e as PromptEvent; listeners.forEach((l) => l()); };
  const onInstalled = () => { deferred = null; listeners.forEach((l) => l()); };
  window.addEventListener("beforeinstallprompt", onPrompt);
  window.addEventListener("appinstalled", onInstalled);
  return () => { window.removeEventListener("beforeinstallprompt", onPrompt); window.removeEventListener("appinstalled", onInstalled); };
}
export const canPromptInstall = () => deferred !== null;
export function onInstallChange(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
export async function promptInstall(): Promise<"accepted" | "dismissed" | "unavailable"> {
  if (!deferred) return "unavailable";
  const e = deferred; deferred = null;
  await e.prompt();
  const r = await e.userChoice.catch(() => ({ outcome: "dismissed" as const }));
  listeners.forEach((l) => l());
  return r.outcome;
}
export function isStandalone() {
  return matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}
export function platformHint(): "ios" | "android" | "other" {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "ios";
  if (/Android/i.test(ua)) return "android";
  return "other";
}
