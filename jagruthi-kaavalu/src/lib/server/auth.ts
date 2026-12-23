import "server-only";
import { cookies } from "next/headers";
import { cache } from "react";
import { asService, asUser } from "./db";
import { AppError } from "./errors";
import { DUMMY_HASH, hashPassword, needsRehash, randomToken, sha256, verifyPassword } from "./crypto";
import { SESSION_COOKIE, SESSION_MAX_AGE, clearSessionCookie, knownDeviceId, newSessionToken, readKnownDeviceCookie, setKnownDeviceCookie, setSessionCookie, tokenFromCookie } from "./session";
import { emailKey, rateLimitCheck, rateLimitRecord } from "./ratelimit";
import { sendMail } from "./mail";
import { supabaseServer } from "./supabase";
import { redirect } from "next/navigation";

export type Locale = "en" | "kn" | "hi";
export type Membership = { householdId: string; householdName: string; role: "admin" | "member" };
export type CurrentUser = {
  id: string; email: string; displayName: string; emailVerified: boolean;
  systemRole: "user" | "system_admin"; locale: Locale; membership: Membership | null;
};

export const authMode = () => (process.env.AUTH_MODE === "supabase" ? "supabase" : "local");

export type SessionInfo = { userId: string; sessionId: string | null; reauthAt: Date | null };

/** The verified identity behind this request. Local mode: the cookie token must match a live
 *  row in local_auth.sessions (revocable). Supabase mode: Supabase verifies its own JWT. */
export const getSessionInfo = cache(async (): Promise<SessionInfo | null> => {
  if (authMode() === "supabase") {
    const sb = await supabaseServer();
    const { data } = await sb.auth.getUser();
    if (!data.user) return null;
    const last = data.user.last_sign_in_at ? new Date(data.user.last_sign_in_at) : null;
    return { userId: data.user.id, sessionId: null, reauthAt: last };
  }
  const token = tokenFromCookie((await cookies()).get(SESSION_COOKIE)?.value);
  if (!token) return null;
  return asService(async (tx) => {
    const [s] = await tx`select id, user_id, reauth_at, last_seen_at from local_auth.sessions
      where token_hash = ${sha256(token)} and revoked_at is null and expires_at > now()`;
    if (!s) return null;
    if (Date.now() - new Date(s.last_seen_at).getTime() > 5 * 60_000) {
      await tx`update local_auth.sessions set last_seen_at = now() where id = ${s.id}`;
    }
    return { userId: s.user_id as string, sessionId: s.id as string, reauthAt: s.reauth_at ? new Date(s.reauth_at) : null };
  });
});

async function currentUserId(): Promise<string | null> {
  return (await getSessionInfo())?.userId ?? null;
}

/** Loads the signed-in user with role and membership from the database on every request,
 *  so removed members and revoked roles lose access immediately. */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const uid = await currentUserId();
  if (!uid) return null;
  return asUser(uid, async (tx) => {
    const [p] = await tx`
      select p.id, p.email::text, p.display_name, p.system_role, p.locale,
             public.my_email_verified() as verified,
             m.household_id, m.role, h.name as household_name
      from public.profiles p
      left join public.household_members m on m.user_id = p.id
      left join public.households h on h.id = m.household_id
      where p.id = ${uid}`;
    if (!p) return null;
    return {
      id: p.id, email: p.email, displayName: p.display_name, emailVerified: !!p.verified,
      systemRole: p.system_role, locale: p.locale,
      membership: p.household_id ? { householdId: p.household_id, householdName: p.household_name, role: p.role } : null,
    } satisfies CurrentUser;
  });
});

export async function requireUser(): Promise<CurrentUser> {
  const u = await getCurrentUser();
  if (!u) throw new AppError("NOT_AUTHENTICATED", 401);
  return u;
}

export async function requireMember(adminOnly = false) {
  const u = await requireUser();
  if (!u.membership) throw new AppError("NOT_IN_HOUSEHOLD", 404);
  if (adminOnly && u.membership.role !== "admin") throw new AppError("FORBIDDEN", 403);
  return u as CurrentUser & { membership: Membership };
}

export async function requireSystemAdmin() {
  const u = await requireUser();
  if (u.systemRole !== "system_admin") {
    // Phase 4: refused privileged API access by a signed-in non-administrator is a platform event
    // (no request body, token or path parameters are stored). Best effort: never masks the 403.
    await asService((tx) => tx`insert into public.audit_logs (actor_id, actor_type, action, outcome, details)
      values (${u.id}, 'user', 'platform.access_denied', 'rejected', ${tx.json({ code: "FORBIDDEN" })})`).catch(() => {});
    throw new AppError("FORBIDDEN", 403);
  }
  return u;
}

/** Household administrator of the caller's own household (the household id always comes
 *  from the server-side membership, never from the request). */
export const requireHouseholdAdmin = () => requireMember(true);

export const REAUTH_WINDOW_MS = 10 * 60_000;
/** Sensitive actions (administrator transfer) need a password re-entry within 10 minutes. */
export async function requireRecentAuth() {
  const s = await getSessionInfo();
  if (!s) throw new AppError("NOT_AUTHENTICATED", 401);
  if (!s.reauthAt || Date.now() - s.reauthAt.getTime() > REAUTH_WINDOW_MS) throw new AppError("REAUTH_REQUIRED", 401);
}

// ---------------------------------------------------------------- local auth provider
const appUrl = () => process.env.APP_URL ?? "http://localhost:3000";

async function issueEmailToken(userId: string, purpose: "verify" | "reset", hours: number) {
  const token = randomToken();
  await asService((tx) => tx`
    insert into local_auth.email_tokens (token_hash, user_id, purpose, expires_at)
    values (${sha256(token)}, ${userId}, ${purpose}, now() + make_interval(hours => ${hours}))`);
  return token;
}

export async function localSignUp(input: { email: string; password: string; name: string; locale: Locale }) {
  const email = input.email.trim().toLowerCase();
  const hash = await hashPassword(input.password);
  const userId = await asService(async (tx) => {
    const existing = await tx`select 1 from auth.users where lower(email) = ${email}`;
    if (existing.length) return null;
    const [u] = await tx`insert into auth.users (email, raw_user_meta_data)
      values (${email}, ${tx.json({ full_name: input.name, locale: input.locale })}) returning id`;
    await tx`insert into local_auth.credentials (user_id, password_hash) values (${u!.id}, ${hash})`;
    return u!.id as string;
  });
  // Same response whether or not the account existed, to avoid account enumeration.
  if (!userId) {
    await sendMail(email, "Jagruthi Kaavalu: sign-in attempt", "Someone tried to register with this email. If it was you, log in or reset your password.");
    return;
  }
  const token = await issueEmailToken(userId, "verify", 24);
  await sendMail(email, "Verify your Jagruthi Kaavalu account", "Open the link to verify your email.", `${appUrl()}/auth/verify?token=${token}`);
}

/** Creates a new server-side session (fresh token on every sign-in: no session fixation),
 *  sets the cookie and prunes the user's old sessions. */
export async function createSession(userId: string, userAgent?: string | null) {
  const { token, cookie } = newSessionToken();
  await asService(async (tx) => {
    await tx`delete from local_auth.sessions where user_id = ${userId} and (expires_at < now() - interval '1 day' or revoked_at < now() - interval '30 days')`;
    await tx`insert into local_auth.sessions (user_id, token_hash, expires_at, reauth_at, user_agent)
      values (${userId}, ${sha256(token)}, now() + make_interval(secs => ${SESSION_MAX_AGE}), now(), ${userAgent?.slice(0, 200) ?? null})`;
    // keep at most 20 live sessions per account
    await tx`update local_auth.sessions set revoked_at = now() where id in (
      select id from local_auth.sessions where user_id = ${userId} and revoked_at is null order by created_at desc offset 20)`;
  });
  await setSessionCookie(cookie);
}

const LOGIN_FAILS = 10, LOGIN_WINDOW = 900;
/** Local sign-in. Failed attempts are limited per email address (10 per 15 minutes), counted
 *  identically whether or not the account exists, so responses never reveal which addresses
 *  are registered (the Phase 1.1 per-account lock did). Successful sign-ins are not limited. */
export async function localSignIn(emailRaw: string, password: string, userAgent?: string | null, source = "direct"): Promise<string> {
  const email = emailRaw.trim().toLowerCase();
  // Failure buckets (Phase 5.1):
  // - a browser holding a valid known-device cookie for this account counts failures in its own bucket,
  //   so flooding the email from elsewhere cannot lock the owner out of a browser they have used before;
  // - otherwise, behind a trusted proxy, per email AND client source; without one ("direct") per email.
  //   An unknown browser can still be blocked for 15 minutes by someone who knows the email.
  const ek = emailKey(email);
  const device = knownDeviceId(await readKnownDeviceCookie(), ek);
  const bucket = device ? `login-fail:dev:${device}` : `login-fail:${ek}${source === "direct" ? "" : `:${source}`}`;
  await rateLimitCheck(bucket, LOGIN_FAILS, LOGIN_WINDOW);
  const row = await asService(async (tx) => {
    const [r] = await tx`select u.id, c.password_hash from auth.users u
      join local_auth.credentials c on c.user_id = u.id where lower(u.email) = ${email}`;
    return r;
  });
  let ok = false;
  if (row) ok = await verifyPassword(password, row.password_hash);
  else await verifyPassword(password, DUMMY_HASH).catch(() => false);   // similar timing for unknown emails
  if (!row || !ok) {
    await rateLimitRecord(bucket, LOGIN_WINDOW);
    throw new AppError("INVALID_CREDENTIALS", 401);
  }
  if (needsRehash(row.password_hash)) {
    const upgraded = await hashPassword(password);
    await asService((tx) => tx`update local_auth.credentials set password_hash = ${upgraded}, updated_at = now() where user_id = ${row.id}`);
  }
  await createSession(row.id, userAgent);
  if (!device) await setKnownDeviceCookie(ek);
  return row.id;
}

export async function localVerifyEmail(token: string) {
  const ok = await asService(async (tx) => {
    const [t] = await tx`update local_auth.email_tokens set consumed_at = now()
      where token_hash = ${sha256(token)} and purpose = 'verify' and consumed_at is null and expires_at > now()
      returning user_id`;
    if (!t) return null;
    await tx`update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now()) where id = ${t.user_id}`;
    return t.user_id as string;
  });
  if (!ok) throw new AppError("TOKEN_INVALID", 400);
  await createSession(ok);
}

export async function localResendVerification(userId: string, email: string) {
  const token = await issueEmailToken(userId, "verify", 24);
  await sendMail(email, "Verify your Jagruthi Kaavalu account", "Open the link to verify your email.", `${appUrl()}/auth/verify?token=${token}`);
}

export async function localRequestReset(emailRaw: string) {
  const email = emailRaw.trim().toLowerCase();
  const [u] = await asService((tx) => tx`select id from auth.users where lower(email) = ${email}`);
  if (!u) return; // silent
  // only the newest reset link works
  await asService((tx) => tx`update local_auth.email_tokens set consumed_at = now() where user_id = ${u.id} and purpose = 'reset' and consumed_at is null`);
  const token = await issueEmailToken(u.id, "reset", 1);
  await sendMail(email, "Reset your Jagruthi Kaavalu password", "Open the link within one hour to choose a new password.", `${appUrl()}/auth/reset?token=${token}`);
}

export async function localResetPassword(token: string, password: string) {
  const hash = await hashPassword(password);
  const ok = await asService(async (tx) => {
    const [t] = await tx`update local_auth.email_tokens set consumed_at = now()
      where token_hash = ${sha256(token)} and purpose = 'reset' and consumed_at is null and expires_at > now()
      returning user_id`;
    if (!t) return false;
    await tx`update local_auth.credentials set password_hash = ${hash}, failed_attempts = 0, locked_until = null, updated_at = now(), password_changed_at = now()
      where user_id = ${t.user_id}`;
    // a password reset signs the account out everywhere
    await tx`update local_auth.sessions set revoked_at = now() where user_id = ${t.user_id} and revoked_at is null`;
    await tx`insert into public.audit_logs (actor_id, actor_type, action, target_type, target_id) values (${t.user_id}, 'user', 'auth.password_reset', 'user', ${t.user_id})`;
    // a reset link proves control of the mailbox
    await tx`update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now()) where id = ${t.user_id}`;
    return true;
  });
  if (!ok) throw new AppError("TOKEN_INVALID", 400);
}

/** For pages (API routes use requireUser, which answers 401): the signed-in user, or a redirect to login. Layouts and pages render concurrently
 *  in the App Router, so a page must not assume its layout's redirect already happened
 *  (previously `(await getCurrentUser())!` threw "Cannot read properties of null" when signed out).
 *  Role and membership checks stay in the layouts and server functions. */
export async function requirePageUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/auth/login");
  return user;
}

/** For household-management pages: household administrators only; everyone else is redirected.
 *  Mirrors src/app/app/manage/layout.tsx, which renders CONCURRENTLY with the page, so a layout
 *  redirect alone would not stop the page's own queries from running for a member. */
export async function requireHouseholdAdminPage(): Promise<CurrentUser & { membership: Membership }> {
  const user = await requirePageUser();
  if (user.membership?.role !== "admin") redirect("/app");
  return user as CurrentUser & { membership: Membership };
}

/** For engineering-console pages: system administrators only; everyone else is redirected
 *  (mirrors src/app/system/layout.tsx, which renders concurrently with the page). */
export async function requireSystemPageUser(): Promise<CurrentUser> {
  const user = await requirePageUser();
  if (user.systemRole !== "system_admin") redirect("/app");
  return user;
}

// ---------------------------------------------------------------- session management (local mode)
/** Revokes the current session server-side (logout) and clears the cookie. */
export async function revokeCurrentSession() {
  const s = await getSessionInfo();
  if (s?.sessionId) await asService((tx) => tx`update local_auth.sessions set revoked_at = now() where id = ${s.sessionId} and revoked_at is null`);
  await clearSessionCookie();
}

/** Signs the account out on every other device; returns how many sessions were revoked. */
export async function revokeOtherSessions(user: CurrentUser): Promise<number> {
  const s = await getSessionInfo();
  if (!s?.sessionId) throw new AppError("NOT_AUTHENTICATED", 401);
  return asService(async (tx) => {
    const r = await tx`update local_auth.sessions set revoked_at = now() where user_id = ${user.id} and id <> ${s.sessionId} and revoked_at is null returning id`;
    await tx`insert into public.audit_logs (actor_id, actor_type, action, target_type, target_id, details)
      values (${user.id}, 'user', 'auth.sessions_revoked', 'user', ${user.id}, ${tx.json({ count: r.length })})`;
    return r.length;
  });
}

export async function otherSessionCount(user: CurrentUser): Promise<number> {
  const s = await getSessionInfo();
  if (!s?.sessionId) return 0;
  const [r] = await asService((tx) => tx`select count(*)::int n from local_auth.sessions
    where user_id = ${user.id} and id <> ${s.sessionId} and revoked_at is null and expires_at > now()`);
  return r!.n as number;
}

async function checkPassword(userId: string, password: string, bucket: string) {
  await rateLimitCheck(bucket, 5, 900);
  const [c] = await asService((tx) => tx`select password_hash from local_auth.credentials where user_id = ${userId}`);
  if (!c || !(await verifyPassword(password, c.password_hash))) {
    await rateLimitRecord(bucket, 900);
    throw new AppError("INVALID_CREDENTIALS", 401);
  }
}

/** Password re-entry for sensitive actions: marks the current session as recently authenticated. */
export async function reauthenticate(user: CurrentUser, password: string) {
  const s = await getSessionInfo();
  if (!s?.sessionId) throw new AppError("NOT_AUTHENTICATED", 401);
  await checkPassword(user.id, password, `reauth:${user.id}`);
  await asService((tx) => tx`update local_auth.sessions set reauth_at = now() where id = ${s.sessionId}`);
}

/** Changes the password after checking the current one; every other session is signed out. */
export async function changePassword(user: CurrentUser, current: string, next: string) {
  const s = await getSessionInfo();
  if (!s?.sessionId) throw new AppError("NOT_AUTHENTICATED", 401);
  await checkPassword(user.id, current, `pwchange:${user.id}`);
  const hash = await hashPassword(next);
  await asService(async (tx) => {
    await tx`update local_auth.credentials set password_hash = ${hash}, updated_at = now(), password_changed_at = now() where user_id = ${user.id}`;
    await tx`update local_auth.sessions set revoked_at = now() where user_id = ${user.id} and id <> ${s.sessionId} and revoked_at is null`;
    await tx`update local_auth.sessions set reauth_at = now() where id = ${s.sessionId}`;
    await tx`insert into public.audit_logs (actor_id, actor_type, action, target_type, target_id) values (${user.id}, 'user', 'auth.password_changed', 'user', ${user.id})`;
  });
}
