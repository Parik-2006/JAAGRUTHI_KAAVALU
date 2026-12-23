"use client";
/* Browser side of Web Push (Phase 5). Permission is requested ONLY from an explicit user action
 * (enablePush), never on page load. Nothing here stores endpoints or keys outside the browser and the
 * server's subscription table. */
import { api } from "./api";

export type Permission = "default" | "granted" | "denied" | "unsupported";
export type BrowserPush = { supported: boolean; permission: Permission; swAvailable: boolean; endpoint: string | null };

const b64 = (s: string) => { const p = "=".repeat((4 - (s.length % 4)) % 4); const raw = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(raw, (c) => c.charCodeAt(0)); };

export function pushSupported() {
  return typeof window !== "undefined" && "Notification" in window && "serviceWorker" in navigator && "PushManager" in window;
}

async function registration() {
  if (!("serviceWorker" in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration().catch(() => undefined)) ?? null;
}

export async function browserPushState(): Promise<BrowserPush> {
  if (!pushSupported()) return { supported: false, permission: "unsupported", swAvailable: false, endpoint: null };
  const reg = await registration();
  const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
  return { supported: true, permission: Notification.permission as Permission, swAvailable: !!reg, endpoint: sub?.endpoint ?? null };
}

export type EnableResult = "ok" | "denied" | "dismissed" | "unsupported" | "no_sw" | "unconfigured" | "offline" | "rejected";

/** User-initiated: asks for permission (if not decided), subscribes this browser and registers it. */
export async function enablePush(vapidKey: string): Promise<EnableResult> {
  if (!pushSupported()) return "unsupported";
  if (!vapidKey) return "unconfigured";
  if (!navigator.onLine) return "offline";
  const p = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
  if (p === "denied") return "denied";
  if (p !== "granted") return "dismissed";
  const reg = await registration();
  if (!reg) return "no_sw";
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(vapidKey) });
  const j = sub.toJSON();
  try { await api("/api/me/push", { body: { endpoint: j.endpoint, keys: j.keys } }); }
  catch { return "rejected"; }
  return "ok";
}

/** Removes this browser's subscription from the account and from the browser. Used by "turn off" and
 *  by sign-out, so a shared phone stops receiving the previous person's alerts. Best effort. */
export async function disablePushHere() {
  const reg = await registration();
  const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
  if (!sub) return;
  await api("/api/me/push", { method: "DELETE", body: { endpoint: sub.endpoint } }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

/** Sign-out: turn off push here, clear this app's private client storage (the language choice is kept so
 *  the offline guide opens in the right language), then end the server session. */
export async function signOutClient() {
  await disablePushHere().catch(() => {});
  try {
    for (const store of [localStorage, sessionStorage]) {
      for (const k of Object.keys(store)) if (k.startsWith("jk") && k !== "jk-locale") store.removeItem(k);
    }
  } catch { /* storage unavailable */ }
  await api("/api/auth/logout", { body: {} }).catch(() => {});
}
