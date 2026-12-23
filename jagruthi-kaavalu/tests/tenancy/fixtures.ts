/* Fixtures for the tenancy tests: households created through the real control-plane functions (so the
 * registration trigger and provisioning job are exercised), and provisioning with the real non-superuser
 * provisioner. */
import postgres from "postgres";
import { randomBytes } from "node:crypto";
import { harness, urlFor, type Harness } from "./harness";
import { provisionTenant, type ProvisionCtx } from "../../src/lib/server/tenancy/provision";
import { aadFor, decryptSecret } from "../../src/lib/server/tenancy/secrets";

export const h = harness as Harness;
let admin: postgres.Sql | null = null;
export const cpAdmin = () => (admin ??= postgres(h.admin, { max: 4, onnotice: () => {} }));

let prov: postgres.Sql | null = null;
export function provisionCtx(log?: (s: string) => void): ProvisionCtx {
  prov ??= postgres(h.provisioner.url, { max: 2, onnotice: () => {} });
  return { control: prov, provisionerLogin: h.provisioner.login, provisionerPassword: h.provisioner.password, server: h.server,
           env: { ...process.env, TENANT_SECRET_KEYS: h.secretKeys }, log };
}

export async function closeFixtures() {
  await admin?.end({ timeout: 2 }); admin = null;
  await prov?.end({ timeout: 2 }); prov = null;
}

let seq = 0;
export const email = (tag: string) => `${tag}.${Date.now()}.${seq++}@t45.local`;

export async function newUser(tag = "u", verified = true): Promise<string> {
  const [u] = await cpAdmin()`insert into auth.users (email, email_confirmed_at) values (${email(tag)}, ${verified ? new Date() : null}) returning id`;
  return u!.id as string;
}

export function asCp<T>(uid: string, fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  return cpAdmin().begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, role: "authenticated" })}, true)`;
    await tx.unsafe("set local role authenticated");
    return fn(tx);
  }) as Promise<T>;
}

/** A household created by the real create_household() in database mode: registered + provision job. */
export async function newHousehold(tag = "home") {
  const admin = await newUser(`${tag}-admin`);
  const [r] = await asCp(admin, (tx) => tx`select public.create_household(${`Home ${tag}`}) as id`);
  return { admin, hid: r!.id as string };
}

export async function provisioned(tag = "home") {
  const x = await newHousehold(tag);
  const res = await provisionTenant(provisionCtx(process.env.JK_TEST_VERBOSE ? console.log : undefined), x.hid);
  return { ...x, db: res.database };
}

/** Decrypted live credentials of a test tenant (test-only: the application never exposes these). */
export async function credentials(hid: string) {
  const rows = await cpAdmin()`select purpose, login, version, key_id, iv, ciphertext, tag from public.tenant_credentials
    where household_id = ${hid} and retired_at is null`;
  const env = { ...process.env, TENANT_SECRET_KEYS: h.secretKeys };
  const out: Record<string, { login: string; password: string; version: number }> = {};
  for (const r of rows) {
    out[r.purpose as string] = { login: r.login as string, version: r.version as number,
      password: decryptSecret({ keyId: r.key_id, iv: r.iv, ciphertext: r.ciphertext, tag: r.tag }, aadFor(hid, r.purpose, r.version), env) };
  }
  return out as { runtime: { login: string; password: string; version: number }; maintenance: { login: string; password: string; version: number } };
}

export const tenantConn = (db: string, login: string, password: string) =>
  postgres(urlFor(h.admin, db, login, password), { max: 1, onnotice: () => {}, connect_timeout: 10 });

/** Resolves to "OK" or the PostgreSQL error code + message of a connection attempt. */
export async function tryConnect(db: string, login: string, password: string) {
  const c = tenantConn(db, login, password);
  try { await c`select 1`; return "OK"; }
  catch (e) { const x = e as { code?: string; message?: string }; return `${x.code ?? "ERR"} ${x.message ?? ""}`; }
  finally { await c.end({ timeout: 1 }).catch(() => {}); }
}

export const randomPassword = () => randomBytes(18).toString("base64url");
