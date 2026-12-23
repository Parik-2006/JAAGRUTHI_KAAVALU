import postgres from "postgres";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadTestEnv } from "../../scripts/env";

loadTestEnv();
export const TEST_URL = process.env.TEST_DATABASE_URL;
/** Restricted login URLs provisioned by tests/helpers/global-setup.ts (Phase 4). */
const roleFile = path.join(os.tmpdir(), "jk-test-roles.json");
const roles = TEST_URL && fs.existsSync(roleFile) ? (JSON.parse(fs.readFileSync(roleFile, "utf8")) as { app: string; worker: string }) : null;
export const APP_TEST_URL = roles?.app;
export const WORKER_TEST_URL = roles?.worker;
export const sql = TEST_URL ? postgres(TEST_URL, { max: 10, onnotice: () => {} }) : (null as unknown as postgres.Sql);
export const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const tok = () => randomBytes(24).toString("hex");

export async function user(email: string, verified = true): Promise<string> {
  const [u] = await sql`insert into auth.users (email, email_confirmed_at) values (${email}, ${verified ? new Date() : null}) returning id`;
  return u!.id as string;
}

export function as<T>(uid: string, fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  return sql.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uid })}, true)`;
    await tx.unsafe("set local role authenticated");
    return fn(tx);
  }) as Promise<T>;
}

export async function errCode(p: Promise<unknown>): Promise<string> {
  try { await p; return "OK"; } catch (e) { return (e as { message: string }).message; }
}

let n = 0;
export const email = (tag: string) => `${tag}.${Date.now()}.${n++}@test.local`;

export async function household(adminEmail = email("admin")) {
  const admin = await user(adminEmail);
  const { id } = (await as(admin, (tx) => tx`select public.create_household('Test Home') as id`))[0]!;
  return { admin, hid: id as string };
}

export async function physicalDevice(hid: string | null = null) {
  const serial = "JK-" + randomBytes(4).toString("hex").toUpperCase();
  const [d] = await sql`insert into public.devices (serial, kind, household_id, state) values (${serial}, 'physical', ${hid}, ${hid ? "active" : "unpaired"}) returning id`;
  await sql`insert into public.device_status (device_id, household_id) values (${d!.id}, ${hid})`;
  return d!.id as string;
}
