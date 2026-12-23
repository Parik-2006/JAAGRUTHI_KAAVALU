import "server-only";
import { householdTx } from "./tenancy/household";
import type { LiveReading } from "@/lib/domain/live-telemetry";

type Member = { id: string; membership: { householdId: string } };

/** Readings older than this are never sent (the longest chart window is 15 minutes). */
export const LIVE_WINDOW_MS = 15 * 60_000;
/** Upper bound per response: 15 min at 2.5 s is 360 readings; a replayed backlog is paged by the cursor. */
const PAGE = 500;

export type LiveDevice = {
  id: string; name: string; serial: string; kind: "physical" | "virtual";
  lastSeenAt: string | null; firmware: string | null; sampleIntervalMs: number | null;
  bootId: string | null; uptimeS: number | null;
};

export type LiveSnapshot = {
  serverTime: string;
  /** The household's active PHYSICAL device, or null. Practice (virtual) data is never returned here. */
  device: LiveDevice | null;
  /** The household has only a virtual practice device (shown as such, without readings). */
  virtualOnly: { name: string; serial: string } | null;
  /** Newest stored reading, even if older than the window (shown as "last reported" when disconnected). */
  latest: LiveReading | null;
  /** Readings with id > `after` (or the whole 15-minute window on the first request), oldest first. */
  readings: LiveReading[];
  /** True when more readings than one page are waiting (the client asks again at once). */
  more: boolean;
  lastValidGas: { at: string; mq6: number | null; mq2: number | null } | null;
  lastValidEnv: { at: string; t: number | null; h: number | null } | null;
};

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

const COLS = `id, sampled_at, received_at, mq6_adc, mq2_adc, temperature_celsius, humidity_percent, ir_detected,
  mq6_baseline, mq2_baseline, mq6_threshold, mq2_threshold, red_led_state, green_led_state, blue_led_state, blue_led_mode,
  buzzer_state, high_reading_count, high_reading_required, baseline_ready, system_status, mq6_valid, mq2_valid, dht22_valid,
  firmware_version, data_source, quality_flags,
  exp_enabled, exp_ready, exp_alarm, exp_high_count, exp_high_required, exp_temp_support, exp_config`;

function toReading(r: Record<string, unknown>): LiveReading {
  return {
    id: Number(r.id), sampledAt: iso(r.sampled_at)!, receivedAt: iso(r.received_at)!,
    mq6: num(r.mq6_adc), mq2: num(r.mq2_adc), t: num(r.temperature_celsius), h: num(r.humidity_percent),
    ir: (r.ir_detected as boolean | null) ?? null,
    mq6Baseline: num(r.mq6_baseline), mq2Baseline: num(r.mq2_baseline), mq6Threshold: num(r.mq6_threshold), mq2Threshold: num(r.mq2_threshold),
    red: (r.red_led_state as boolean | null) ?? null, green: (r.green_led_state as boolean | null) ?? null,
    blue: (r.blue_led_state as boolean | null) ?? null, blueMode: (r.blue_led_mode as LiveReading["blueMode"]) ?? null,
    buzzer: (r.buzzer_state as boolean | null) ?? null,
    highCount: num(r.high_reading_count), highRequired: num(r.high_reading_required),
    baselineReady: (r.baseline_ready as boolean | null) ?? null,
    status: (r.system_status as string | null) ?? null,
    mq6Valid: !!r.mq6_valid, mq2Valid: !!r.mq2_valid, dhtValid: !!r.dht22_valid,
    firmware: (r.firmware_version as string | null) ?? null,
    simulated: r.data_source === "REAL_DURING_SOFTWARE_SIM",
    warmingUp: Array.isArray(r.quality_flags) && (r.quality_flags as string[]).includes("warming_up"),
    expEnabled: (r.exp_enabled as boolean | null) ?? null, expReady: (r.exp_ready as boolean | null) ?? null,
    expAlarm: (r.exp_alarm as boolean | null) ?? null, expCount: num(r.exp_high_count), expRequired: num(r.exp_high_required),
    expTempSupport: (r.exp_temp_support as boolean | null) ?? null,
    expConfig: (r.exp_config as LiveReading["expConfig"]) ?? null,
  };
}

/** Live hardware snapshot for the household dashboard. Runs as the member (household RLS, in the
 *  household's own database in database mode); every query is bounded by the (device_id, sampled_at)
 *  index and a row limit. `after` is the highest reading id the client already holds. */
export async function liveSnapshot(user: Member, after: number | null): Promise<LiveSnapshot> {
  return householdTx(user, async (tx) => {
    const hid = user.membership.householdId;
    const devices = await tx`
      select d.id, d.name, d.serial, d.kind, d.last_seen_at, d.firmware_version, s.sample_interval_ms, s.boot_id, s.uptime_s
      from public.devices d left join public.device_status s on s.device_id = d.id
      where d.household_id = ${hid} and d.state = 'active'
      order by (d.kind = 'physical') desc, d.created_at`;
    const phys = devices.find((d) => d.kind === "physical");
    const virt = devices.find((d) => d.kind === "virtual");
    const serverTime = new Date().toISOString();
    if (!phys) {
      return { serverTime, device: null, virtualOnly: virt ? { name: virt.name, serial: virt.serial } : null,
        latest: null, readings: [], more: false, lastValidGas: null, lastValidEnv: null };
    }
    const [latestRow] = await tx.unsafe(`select ${COLS} from public.sensor_readings where device_id = $1 order by sampled_at desc, id desc limit 1`, [phys.id]);
    const rows = after === null
      ? await tx.unsafe(`select ${COLS} from public.sensor_readings where device_id = $1 and sampled_at > now() - interval '15 minutes'
          order by id limit ${PAGE + 1}`, [phys.id])
      : await tx.unsafe(`select ${COLS} from public.sensor_readings where device_id = $1 and sampled_at > now() - interval '15 minutes' and id > $2
          order by id limit ${PAGE + 1}`, [phys.id, after]);
    const [g] = await tx`select sampled_at, mq6_adc, mq2_adc from public.sensor_readings
      where device_id = ${phys.id} and mq6_valid and mq2_valid order by sampled_at desc limit 1`;
    const [e] = await tx`select sampled_at, temperature_celsius, humidity_percent from public.sensor_readings
      where device_id = ${phys.id} and dht22_valid order by sampled_at desc limit 1`;
    return {
      serverTime,
      device: {
        id: phys.id, name: phys.name, serial: phys.serial, kind: "physical", lastSeenAt: iso(phys.last_seen_at),
        firmware: phys.firmware_version ?? null, sampleIntervalMs: num(phys.sample_interval_ms), bootId: phys.boot_id ?? null, uptimeS: num(phys.uptime_s),
      },
      virtualOnly: null,
      latest: latestRow ? toReading(latestRow) : null,
      readings: rows.slice(0, PAGE).map(toReading),
      more: rows.length > PAGE,
      lastValidGas: g ? { at: iso(g.sampled_at)!, mq6: num(g.mq6_adc), mq2: num(g.mq2_adc) } : null,
      lastValidEnv: e ? { at: iso(e.sampled_at)!, t: num(e.temperature_celsius), h: num(e.humidity_percent) } : null,
    };
  });
}
