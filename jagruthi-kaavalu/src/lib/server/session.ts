import "server-only";
import { cookies } from "next/headers";
import { hmac, randomToken, safeEqual } from "./crypto";

/* Local-mode session cookie (Phase 2).
 * The cookie holds an opaque random token plus an HMAC of it. The token's SHA-256 digest is
 * looked up in local_auth.sessions on every request, so sessions are revocable (logout,
 * password change, "sign out other sessions") instead of staying valid until expiry. The
 * HMAC lets obviously forged cookies be rejected without a database query.
 * Cookie flags: HttpOnly, SameSite=Lax, Path=/, Secure in production (plain-HTTP localhost
 * keeps working in development). A new token is issued at every sign-in (no fixation). */

export const SESSION_COOKIE = "jk_session";
export const SESSION_MAX_AGE = 60 * 60 * 24 * 7;
const EXAMPLE_SECRET = "change-me-to-a-long-random-string-of-at-least-32-chars";

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be at least 32 characters");
  if (process.env.NODE_ENV === "production" && process.env.ALLOW_EXAMPLE_SECRET !== "1" && s === EXAMPLE_SECRET) {
    throw new Error("SESSION_SECRET is still the example value from .env.example; generate a new one");
  }
  return s;
}

export function newSessionToken() {
  const token = randomToken(32);
  return { token, cookie: `${token}.${hmac(secret(), token)}` };
}

/** Returns the raw token if the cookie is well-formed and correctly signed, else null. */
export function tokenFromCookie(value: string | undefined): string | null {
  if (!value || value.length > 200) return null;
  const [token, sig] = value.split(".");
  if (!token || !sig || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  return safeEqual(sig, hmac(secret(), token)) ? token : null;
}

export async function setSessionCookie(cookie: string) {
  (await cookies()).set(SESSION_COOKIE, cookie, {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: SESSION_MAX_AGE,
  });
}

export async function clearSessionCookie() {
  (await cookies()).delete(SESSION_COOKIE);
}

/* Known-device cookie (Phase 5.1; OWASP "device cookies" against targeted lock-out).
 * After a successful sign-in the browser gets a signed, HttpOnly cookie naming the account (by a
 * pseudonymous email key, never the address) and a random device id. On later sign-ins from that
 * browser, failed attempts are counted in the device's own bucket instead of the shared per-email
 * bucket. Someone who floods a known email with wrong passwords therefore exhausts only the shared
 * bucket, which still limits guessing from unknown browsers, and cannot lock the owner out of a
 * browser they have used before. The cookie grants no access by itself: it only selects which
 * failure counter applies, and that counter has the same limit. One account per browser: signing
 * in to another account replaces it. */
export const DEVICE_COOKIE = "jk_known_device";
const DEVICE_MAX_AGE = 60 * 60 * 24 * 180;
const deviceSig = (body: string) => hmac(secret(), `known-device:${body}`);

/** The device id if `value` is a correctly signed known-device cookie for this email key, else null. */
export function knownDeviceId(value: string | undefined, emailKey: string): string | null {
  if (!value || value.length > 200) return null;
  const [key, id, sig] = value.split(".");
  if (!key || !id || !sig || key !== emailKey || !/^[A-Za-z0-9_-]{20,40}$/.test(id)) return null;
  return safeEqual(sig, deviceSig(`${key}.${id}`)) ? id : null;
}

export async function readKnownDeviceCookie() {
  return (await cookies()).get(DEVICE_COOKIE)?.value;
}

export async function setKnownDeviceCookie(emailKey: string) {
  const id = randomToken(16);
  (await cookies()).set(DEVICE_COOKIE, `${emailKey}.${id}.${deviceSig(`${emailKey}.${id}`)}`, {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/api/auth", maxAge: DEVICE_MAX_AGE,
  });
}
