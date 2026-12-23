import { randomBytes } from "node:crypto";
import type postgres from "postgres";
import { hashPassword } from "../../src/lib/server/crypto";
import { PASSWORD } from "./helpers";

/* Analytics fixture households for the e2e suites, created in the isolated jk_e2e database.
 * All telemetry here is SYNTHETIC. Two kinds:
 *  - security fixtures (phase3-analytics.spec.ts): adversarial strings such as a CSV
 *    formula-injection display name; never used for screenshots;
 *  - demonstration fixtures (phase3-1-layout.spec.ts): fictional people, flagged
 *    households.is_demonstration = true so every page labels the data as synthetic. */

export type Sql = ReturnType<typeof postgres>;
export type AnalyticsFixture = { hid: string; adminId: string; memberId: string; deviceId: string; adminEmail: string; memberEmail: string };

export async function makeUser(sql: Sql, email: string, name: string) {
  const [u] = await sql`insert into auth.users (email, email_confirmed_at, raw_user_meta_data) values (${email}, now(), ${sql.json({ full_name: name })}) returning id`;
  await sql`insert into local_auth.credentials (user_id, password_hash) values (${u!.id}, ${await hashPassword(PASSWORD)})`;
  return u!.id as string;
}

/** Household with one physical device and 3 days of synthetic readings every 30 s, a 4-hour gap
 *  30–34 h ago, 18 readings with an invalid MQ-6, one resolved possible-leak incident
 *  acknowledged after 90 s, notification log rows and one audit event. */
export async function createAnalyticsHousehold(sql: Sql, o: {
  tag: string; householdName: string; adminName: string; memberName: string; demonstration: boolean; deviceName: string;
}): Promise<AnalyticsFixture> {
  const adminEmail = `admin.${o.tag}@fixture.test`, memberEmail = `member.${o.tag}@fixture.test`;
  const adminId = await makeUser(sql, adminEmail, o.adminName);
  const memberId = await makeUser(sql, memberEmail, o.memberName);
  const [h] = await sql`insert into public.households (name, created_by) values (${o.householdName}, ${adminId}) returning id`;
  const hid = h!.id as string;
  if (o.demonstration) await sql`update public.households set is_demonstration = true where id = ${hid}`;
  await sql`insert into public.household_members (household_id, user_id, role) values (${hid}, ${adminId}, 'admin'), (${hid}, ${memberId}, 'member')`;
  const [dev] = await sql`insert into public.devices (serial, name, kind, household_id, state, paired_at, last_seen_at, firmware_version)
    values (${"JK-F" + randomBytes(3).toString("hex").toUpperCase()}, ${o.deviceName}, 'physical', ${hid}, 'active', now() - interval '3 days', now() - interval '20 seconds', 'fixture-1.0') returning id`;
  const deviceId = dev!.id as string;
  await sql`insert into public.device_status (device_id, household_id, sample_interval_ms, mq6_threshold, mq2_threshold, mq6_baseline, mq2_baseline, mq6_valid, mq2_valid, dht22_valid, system_status)
    values (${deviceId}, ${hid}, 2500, 339, 1007, 239, 775, true, true, true, 'NORMAL')`;
  // one timestamp for the whole fixture, so every derived duration is exact
  const [{ t0 }] = await sql`select now() as t0` as unknown as [{ t0: Date }];
  await sql`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc, mq6_valid, mq2_valid,
      temperature_celsius, humidity_percent, dht22_valid, mq6_threshold, mq2_threshold)
    select ${hid}, ${deviceId}, 'fixture', g, ${t0}::timestamptz - interval '3 days' + g * interval '30 seconds',
      240 + (g % 40), 760 + (g % 30), g % 500 <> 7, true,
      -- slow daily cycle plus a little noise (synthetic; shaped like a real room, not a sawtooth)
      round((27 + 1.5 * sin(g / 2880.0 * 2 * pi()) + ((g * 7919) % 5) / 10.0)::numeric, 1),
      round((58 + 6 * cos(g / 2880.0 * 2 * pi()) + ((g * 104729) % 3))::numeric, 1), true, 339, 1007
    from generate_series(0, 8630) g
    where not (${t0}::timestamptz - interval '3 days' + g * interval '30 seconds' between ${t0}::timestamptz - interval '34 hours' and ${t0}::timestamptz - interval '30 hours')`;
  const start = new Date(new Date(t0).getTime() - 2 * 86400_000);
  const [al] = await sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation, status, started_at, resolved_at)
    values (${hid}, ${deviceId}, 'POSSIBLE_LEAK', 'critical', false, 'resolved', ${start}, ${new Date(start.getTime() + 360_000)}) returning id`;
  await sql`insert into public.alert_acknowledgements (alert_id, user_id, acknowledged_at) values (${al!.id}, ${memberId}, ${new Date(start.getTime() + 90_000)})`;
  await sql`insert into public.notification_logs (household_id, user_id, alert_id, channel, status, detail)
    values (${hid}, ${adminId}, ${al!.id}, 'push', 'skipped', 'push not configured'), (${hid}, ${memberId}, ${al!.id}, 'in_app', 'sent', null)`;
  await sql`insert into public.audit_logs (actor_id, actor_type, household_id, action, outcome) values (${adminId}, 'user', ${hid}, 'household.rename', 'ok')`;
  return { hid, adminId, memberId, deviceId, adminEmail, memberEmail };
}
