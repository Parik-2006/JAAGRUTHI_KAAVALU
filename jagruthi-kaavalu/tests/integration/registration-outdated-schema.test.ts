import { afterAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import postgres from "postgres";
import { migrate } from "../../scripts/migrate";
import { TEST_URL } from "../helpers/db";

/* Phase 5.2 regression: the owner's development database was still at migration 0005 while the
 * code (since Phase 4) runs service queries as `jk_service`. Registration and sign-in then failed
 * with Postgres 42501 "permission denied for table rate_limits", shown to the user as
 * "You do not have permission to do that." (403 FORBIDDEN).
 *
 * Reproduced here on a throwaway database (jk_outdated, derived from TEST_DATABASE_URL; created
 * and dropped by this test; never jk_dev), connected as the owner exactly like the owner's
 * .env.local was:
 *   1. at 0005 the API must answer 503 DATABASE_UPGRADE_REQUIRED, never 403 FORBIDDEN;
 *   2. after `migrate` (forward only, no reset) registration succeeds and creates exactly one
 *      account with its password hash; a repeated registration with the same email answers the
 *      same way and creates nothing (no account enumeration). */

const d = TEST_URL ? describe : describe.skip;
const DBNAME = "jk_outdated";
const URL_OUT = TEST_URL ? Object.assign(new URL(TEST_URL), { pathname: `/${DBNAME}` }).toString() : "";
const ADMIN_URL = TEST_URL ? Object.assign(new URL(TEST_URL), { pathname: "/postgres" }).toString() : "";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {}, getAll: () => [] }) }));

const g = globalThis as unknown as { __jkSql?: postgres.Sql };
let check: postgres.Sql | null = null;

async function post(handler: (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>, path: string, body: unknown) {
  const req = new NextRequest(`http://localhost:3000${path}`, {
    method: "POST", headers: { "content-type": "application/json", host: "localhost:3000" }, body: JSON.stringify(body),
  });
  const res = await handler(req, { params: Promise.resolve({}) });
  return { status: res.status, json: (await res.json()) as { ok: boolean; data?: unknown; error?: { code: string } } };
}

afterAll(async () => {
  await check?.end();
  await g.__jkSql?.end({ timeout: 5 });
  delete g.__jkSql;
  if (!TEST_URL) return;
  const admin = postgres(ADMIN_URL, { onnotice: () => {}, max: 1 });
  await admin.unsafe(`drop database if exists ${DBNAME} with (force)`);
  await admin.end();
}, 60_000);   // closing pools and a forced drop can exceed the 10 s default while the full suite loads PostgreSQL

d("registration on a database older than the code (Phase 5.2 regression)", () => {
  it("reports DATABASE_UPGRADE_REQUIRED at 0005, and registers normally after the forward migration", async () => {
    if (!URL_OUT.endsWith(`/${DBNAME}`)) throw new Error("guard: this test must use its own throwaway database");
    const admin = postgres(ADMIN_URL, { onnotice: () => {}, max: 1 });
    await admin.unsafe(`drop database if exists ${DBNAME} with (force)`);
    await admin.unsafe(`create database ${DBNAME}`);
    await admin.end();

    await migrate(URL_OUT, false, () => {}, "20261129000005_simulation_heartbeat.sql");   // the owner's state
    check = postgres(URL_OUT, { onnotice: () => {}, max: 1 });
    expect((await check`select count(*)::int n from jk_meta.migrations`)[0]!.n).toBe(5);
    // the precondition of the original failure: jk_service exists cluster-wide (created by other databases' migrations)
    expect((await check`select count(*)::int n from pg_roles where rolname = 'jk_service'`)[0]!.n).toBe(1);

    // point the server modules at the outdated database, connected as the owner (as .env.local was)
    delete g.__jkSql;
    process.env.DATABASE_URL = URL_OUT;
    process.env.SESSION_SECRET = "test-secret-test-secret-test-secret-0123456789";
    process.env.AUTH_MODE = "local";
    process.env.LOCAL_MAILBOX = "1";
    const { POST: register } = await import("@/app/api/auth/register/route");
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { resetSchemaGuardCache } = await import("@/lib/server/schema-guard");
    resetSchemaGuardCache();

    const email = `outdated.${Date.now()}@test.local`;
    const body = { email, password: "Correct-Horse-9-battery", name: "Outdated Schema Check", locale: "en" };

    const before = await post(register, "/api/auth/register", body);
    expect(before.status).not.toBe(403);
    expect(before.status).toBe(503);
    expect(before.json.error?.code).toBe("DATABASE_UPGRADE_REQUIRED");
    const signIn = await post(login, "/api/auth/login", { email, password: body.password });
    expect(signIn.status).toBe(503);
    expect(signIn.json.error?.code).toBe("DATABASE_UPGRADE_REQUIRED");
    expect((await check`select count(*)::int n from auth.users`)[0]!.n).toBe(0);   // nothing half-created

    await migrate(URL_OUT, false, () => {});                                        // forward only, no reset
    resetSchemaGuardCache();

    const after = await post(register, "/api/auth/register", body);
    expect(after.status).toBe(200);
    expect(after.json).toEqual({ ok: true, data: { checkEmail: true } });
    const [acct] = await check`select u.id, (c.password_hash is not null) has_hash, (p.id is not null) has_profile
      from auth.users u left join local_auth.credentials c on c.user_id = u.id left join public.profiles p on p.id = u.id
      where lower(u.email) = ${email}`;
    expect(acct?.has_hash).toBe(true);
    expect(acct?.has_profile).toBe(true);

    // duplicate: same response, no second account, existing password hash untouched
    const hashBefore = (await check`select password_hash from local_auth.credentials where user_id = ${acct!.id}`)[0]!.password_hash;
    const dup = await post(register, "/api/auth/register", { ...body, password: "Another-Horse-7-battery" });
    expect(dup.status).toBe(200);
    expect(dup.json).toEqual(after.json);
    expect((await check`select count(*)::int n from auth.users where lower(email) = ${email}`)[0]!.n).toBe(1);
    expect((await check`select password_hash from local_auth.credentials where user_id = ${acct!.id}`)[0]!.password_hash).toBe(hashBefore);
  }, 120_000);
});
