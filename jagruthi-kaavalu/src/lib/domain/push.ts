/** Web Push policy. Pure, unit-tested (tests/unit/phase5-domain.test.ts). */

/** Push services used by the browsers this PWA supports. A subscription endpoint is a URL the SERVER
 *  will POST to, so arbitrary endpoints would let any signed-in user make the server send requests to
 *  hosts of their choosing (SSRF). Only these hosts are accepted; PUSH_ENDPOINT_EXTRA_HOSTS (comma-
 *  separated exact host names) can add a private push service. */
const SUFFIXES = [".push.services.mozilla.com", ".notify.windows.com", ".push.apple.com"];
const EXACT = ["fcm.googleapis.com", "android.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"];

export function pushEndpointAllowed(endpoint: string, extraHosts = (typeof process !== "undefined" ? process.env.PUSH_ENDPOINT_EXTRA_HOSTS : "") ?? ""): boolean {
  let u: URL;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== "https:" || u.port !== "" || u.username || u.password) return false;
  const h = u.hostname.toLowerCase();
  if (EXACT.includes(h) || SUFFIXES.some((s) => h.endsWith(s) && h.length > s.length)) return true;
  return extraHosts.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean).includes(h);
}

export type PushErrorKind = "expired" | "transient" | "permanent";
/** 404/410: the subscription no longer exists. 429, 5xx and network errors: worth retrying. Others
 *  (400 bad request, 401/403 VAPID rejected, 413 too large): retrying would not help. */
export function classifyPushError(statusCode: number | undefined): PushErrorKind {
  if (statusCode === 404 || statusCode === 410) return "expired";
  if (statusCode === undefined || statusCode === 429 || statusCode >= 500) return "transient";
  return "permanent";
}

/** Total attempts per (alert, person), including the first. */
export const PUSH_MAX_ATTEMPTS = 3;
/** Back-off after attempt n (1-based): 30 s, then 2 min. */
export function nextRetryAt(attemptsDone: number, now: Date) {
  const delay = attemptsDone <= 1 ? 30_000 : 120_000;
  return new Date(now.getTime() + delay);
}

/** Notification categories. Personal category switches apply only to non-critical ones. */
export type AlertCategory = "critical" | "warning" | "connectivity" | "info";
export function alertCategory(type: string): AlertCategory {
  switch (type) {
    case "POSSIBLE_LEAK": return "critical";
    case "SENSOR_FAULT": return "warning";
    case "DEVICE_OFFLINE": case "POWER_FAILURE": return "connectivity";
    default: return "info";
  }
}
