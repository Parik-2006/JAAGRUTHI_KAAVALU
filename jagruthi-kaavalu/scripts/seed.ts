/* Local demo seed. Creates demo accounts, a household, a virtual device and one unpaired
 * physical device identity for the pairing demo. It inserts NO sensor readings: real
 * telemetry only ever comes from hardware, and simulated data only from the simulator.
 * Refuses to run against a non-local database unless SEED_ALLOW_REMOTE=1. */
import postgres from "postgres";
import { createHash, randomBytes, scrypt as _scrypt } from "node:crypto";
import { promisify } from "node:util";
import { loadEnv } from "./env";

loadEnv();
const scrypt = promisify(_scrypt) as (pw: string, salt: Buffer, len: number, o: object) => Promise<Buffer>;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
async function hash(pw: string) {
  const salt = randomBytes(16);
  const key = await scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${salt.toString("base64")}$${key.toString("base64")}`;
}

export const DEMO_PASSWORD = "kaavalu2026";
export const DEMO = {
  admin: { email: "admin@jk.local", name: "Asha Rao", locale: "kn" },
  member: { email: "ravi@jk.local", name: "Ravi Rao", locale: "en" },
  member2: { email: "meena@jk.local", name: "Meena Rao", locale: "hi" },
  engineer: { email: "engineer@jk.local", name: "Lab Engineer", locale: "en" },
  invitee: "nisha@jk.local",
};

export async function seed(url: string, log = console.log) {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1"].includes(host) && process.env.SEED_ALLOW_REMOTE !== "1") throw new Error("Refusing to seed a remote database");
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const pw = await hash(DEMO_PASSWORD);
    const ids: Record<string, string> = {};
    for (const [k, u] of Object.entries({ admin: DEMO.admin, member: DEMO.member, member2: DEMO.member2, engineer: DEMO.engineer })) {
      const [row] = await sql`insert into auth.users (email, email_confirmed_at, raw_user_meta_data)
        values (${u.email}, now(), ${sql.json({ full_name: u.name, locale: u.locale })})
        on conflict (email) do update set email_confirmed_at = coalesce(auth.users.email_confirmed_at, now()) returning id`;
      ids[k] = row!.id;
      await sql`insert into local_auth.credentials (user_id, password_hash) values (${row!.id}, ${pw}) on conflict (user_id) do update set password_hash = excluded.password_hash`;
    }
    const admins = (process.env.SYSTEM_ADMIN_EMAILS ?? DEMO.engineer.email).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    await sql`update public.profiles set system_role = 'system_admin' where lower(email::text) = any(${admins})`;

    const [existing] = await sql`select household_id from public.household_members where user_id = ${ids.admin!}`;
    let hid = existing?.household_id as string | undefined;
    if (!hid) {
      const [h] = await sql`insert into public.households (name, created_by, research_consent) values ('Rao family, Jayanagar', ${ids.admin!}, true) returning id`;
      hid = h!.id;
      await sql`insert into public.household_members (household_id, user_id, role) values (${hid!}, ${ids.admin!}, 'admin')`;
      await sql`insert into public.household_members (household_id, user_id, role) values (${hid!}, ${ids.member!}, 'member')`;
      await sql`insert into public.household_members (household_id, user_id, role) values (${hid!}, ${ids.member2!}, 'member')`;
    }
    // one pending invitation, so the 4/4 capacity indicator is visible
    const invToken = randomBytes(32).toString("base64url");
    await sql`delete from public.household_invitations where household_id = ${hid!} and status = 'pending'`;
    await sql`insert into public.household_invitations (household_id, email, token_hash, invited_by, expires_at)
      values (${hid!}, ${DEMO.invitee}, ${sha(invToken)}, ${ids.admin!}, now() + interval '72 hours')`;

    const [virt] = await sql`select id from public.devices where household_id = ${hid!} and kind = 'virtual' and state = 'active'`;
    if (!virt) {
      const [d] = await sql`insert into public.devices (serial, household_id, kind, state, name, firmware_version, paired_at)
        values ('JK-VDEMO0001', ${hid!}, 'virtual', 'active', 'Virtual demo sensor', 'virtual-1.0', now()) on conflict (serial) do update set household_id = excluded.household_id returning id`;
      await sql`insert into public.device_status (device_id, household_id, mq6_baseline, mq2_baseline, mq6_threshold, mq2_threshold, mq6_valid, mq2_valid, dht22_valid, valve_reported, valve_mode, sample_interval_ms)
        values (${d!.id}, ${hid!}, 239, 775, 339, 1007, true, true, true, 'open', 'simulated', 2500) on conflict (device_id) do nothing`;
    }

    // Unpaired physical identity for the pairing demo / real ESP32. Secret printed once.
    const secret = randomBytes(32).toString("base64url");
    const code = "JKDEMO" + randomBytes(1).toString("hex").toUpperCase();
    const [phys] = await sql`insert into public.devices (serial, kind, name) values ('JK-ESP32DEMO', 'physical', 'Kitchen sensor')
      on conflict (serial) do update set name = excluded.name returning id, household_id`;
    await sql`update public.device_credentials set revoked_at = now() where device_id = ${phys!.id} and revoked_at is null`;
    await sql`insert into public.device_credentials (device_id, secret_hash) values (${phys!.id}, ${sha(secret)})`;
    await sql`insert into public.device_status (device_id) values (${phys!.id}) on conflict do nothing`;
    if (!phys!.household_id) {
      await sql`update public.device_pairing_tokens set consumed_at = now() where device_id = ${phys!.id} and consumed_at is null`;
      await sql`insert into public.device_pairing_tokens (device_id, code_hash, expires_at) values (${phys!.id}, ${sha(code)}, now() + interval '24 hours')`;
    }
    log(`\nSeeded. Password for every demo account: ${DEMO_PASSWORD}`);
    log(`  household admin  ${DEMO.admin.email}  (Kannada UI)`);
    log(`  family member    ${DEMO.member.email}  (English UI), ${DEMO.member2.email} (Hindi UI)`);
    log(`  system admin     ${DEMO.engineer.email}`);
    log(`  pending invite   ${DEMO.invitee}  link: ${process.env.APP_URL ?? "http://localhost:3000"}/invite/${invToken}`);
    log(`\nPhysical device identity (flash into firmware/jagruthi_kaavalu/secrets.h):`);
    log(`  DEVICE_ID     ${phys!.id}\n  DEVICE_SECRET ${secret}`);
    if (!phys!.household_id) log(`  pairing code  ${code} (valid 24 h, single use)`);
    return { ids, hid: hid!, invToken, physId: phys!.id as string, secret, code };
  } finally {
    await sql.end();
  }
}

if (process.argv[1]?.endsWith("seed.ts")) {
  seed(process.argv.includes("--test") ? process.env.TEST_DATABASE_URL! : process.env.DATABASE_URL!).catch((e) => { console.error(e); process.exit(1); });
}
