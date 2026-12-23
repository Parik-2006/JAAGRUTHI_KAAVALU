/* USB serial bridge protocol (firmware/jk_live_usb). Pure: parsing a `@JK {json}` line and turning
 * readings into the existing POST /api/device/telemetry body. Unit-tested in tests/unit/serial-bridge.test.ts. */

export type FirmwareLine = {
  v: number; fw: string; boot: string; seq: number; up: number; int: number;
  mq6: number; mq2: number; b6: number; b2: number; t6: number; t2: number;
  t: number | null; h: number | null; dht: boolean; ir: boolean;
  g: boolean; r: boolean; bl: "off" | "on" | "blinking"; bz: boolean;
  hc: number; hr: number; cal: "waiting" | "calibrating" | "ready" | "failed";
  sim: boolean; warn: boolean; st: string;
  // firmware 1.1.0+: provisional experimental anomaly detection (absent in older firmware)
  xm?: boolean; xi?: boolean; xa?: boolean; xn?: number; xr?: number;
  x6?: number; x2?: number; xh6?: number; xh2?: number; xt?: number; xts?: boolean; xw?: number;
  xs?: boolean;   // experimental self-test (X): synthetic readings, a TEST, never a real incident
  net?: "wifi" | "usb";   // firmware 1.2.0+: who uploads. "wifi" = the board itself, so the bridge must not
};

const EXP_INTS = ["xn", "xr", "x6", "x2", "xh6", "xh2", "xw"] as const;
const EXP_BOOLS = ["xm", "xi", "xa", "xts", "xs"] as const;

/** A parsed line plus the laptop time it was received and, optionally, the boot id the bridge assigned
 *  (`usb-<firmware boot>-<bridge session>`: unique even if a reset repeated the firmware's random boot id). */
export type Sample = FirmwareLine & { at: number; bootId?: string };
const bootIdOf = (s: Sample) => s.bootId ?? `usb-${s.boot}`;

const isInt = (x: unknown) => typeof x === "number" && Number.isInteger(x);
const isNumOrNull = (x: unknown) => x === null || (typeof x === "number" && Number.isFinite(x));
const isBool = (x: unknown) => typeof x === "boolean";

/** Returns the parsed line, or null if the line is not a complete, well-formed `@JK` record (a line cut
 *  by a reset or a USB hiccup is dropped, never half-used). */
export function parseLine(line: string): FirmwareLine | null {
  const i = line.indexOf("@JK {");
  if (i < 0) return null;
  let o: Record<string, unknown>;
  try { o = JSON.parse(line.slice(i + 4).trim()); } catch { return null; }
  if (o.v !== 1) return null;
  if (typeof o.fw !== "string" || o.fw.length < 1 || o.fw.length > 24) return null;
  if (typeof o.boot !== "string" || !/^[A-Za-z0-9]{1,16}$/.test(o.boot)) return null;
  for (const k of ["seq", "up", "int", "mq6", "mq2", "b6", "b2", "t6", "t2", "hc", "hr"]) if (!isInt(o[k])) return null;
  for (const k of ["t", "h"]) if (!isNumOrNull(o[k])) return null;
  for (const k of ["dht", "ir", "g", "r", "bz", "sim", "warn"]) if (!isBool(o[k])) return null;
  if (!["off", "on", "blinking"].includes(o.bl as string)) return null;
  if (!["waiting", "calibrating", "ready", "failed"].includes(o.cal as string)) return null;
  if (typeof o.st !== "string" || o.st.length > 24) return null;
  const adc = (n: unknown) => (n as number) >= 0 && (n as number) <= 4095;
  if (!adc(o.mq6) || !adc(o.mq2)) return null;
  if (o.net !== undefined && o.net !== "wifi" && o.net !== "usb") return null;
  // experimental fields: all or none
  const present = [...EXP_INTS, ...EXP_BOOLS, "xt"].filter((k) => k in o).length;
  if (present) {
    if (present !== EXP_INTS.length + EXP_BOOLS.length + 1) return null;
    for (const k of EXP_INTS) if (!isInt(o[k])) return null;
    for (const k of EXP_BOOLS) if (!isBool(o[k])) return null;
    if (typeof o.xt !== "number" || !Number.isFinite(o.xt)) return null;
    if (!adc(o.x6) || !adc(o.x2) || !adc(o.xh6) || !adc(o.xh2)) return null;
  }
  return o as unknown as FirmwareLine;
}

/** Readings at or below the bottom rail mean "disconnected / unpowered" (lib/domain/detection.ts). */
const ADC_LOW_RAIL = 5;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const inRange = (x: number | null, lo: number, hi: number) => (x === null ? null : x >= lo && x <= hi ? x : null);

/** Batches only hold samples that agree on these, because the telemetry body carries them once. */
export const batchKey = (s: Sample) => `${bootIdOf(s)}|${s.fw}|${s.sim}|${s.cal}|${s.b6}|${s.b2}|${s.t6}|${s.t2}` +
  `|${s.xs ?? "-"}|${s.xm ?? "-"}|${s.x6 ?? "-"}|${s.x2 ?? "-"}|${s.xh6 ?? "-"}|${s.xh2 ?? "-"}|${s.xr ?? "-"}|${s.xt ?? "-"}|${s.xw ?? "-"}`;

/** Which firmware rules are driving the red LED and buzzer. A real reading (calibrated or experimental)
 *  outranks the "1" software simulation, so a genuine incident is never filed as a device test. */
export function warningSources(s: FirmwareLine) {
  const out: ("relative" | "experimental" | "experimental_self_test" | "simulation")[] = [];
  if (s.warn) out.push("relative");
  if (s.xa && !s.xs) out.push("experimental");
  if (s.xa && s.xs) out.push("experimental_self_test");
  if (s.sim) out.push("simulation");
  return out;
}

/** Builds the telemetry body for consecutive samples that share `batchKey` (oldest first). `sendNow` is the
 *  laptop time of the upload: the batch uptime is the board's uptime NOW (estimated), so the server's
 *  uptime-based time check agrees with `ts` even for readings held back during an outage. */
export function telemetryBody(batch: Sample[], sendNow = Date.now()) {
  const last = batch[batch.length - 1]!;
  return {
    boot_id: bootIdOf(last),
    firmware_version: last.fw,
    uptime_ms: last.up + Math.max(0, sendNow - last.at),
    sample_interval_ms: clamp(last.int, 500, 60_000),
    warming_up: last.cal !== "ready",
    // the firmware's own alarm: red LED and buzzer (calibrated rule, experimental anomaly, or the "1"
    // software simulation). It is a software simulation only when no real rule is active.
    local_warning: last.warn || !!last.xa || last.sim,
    software_simulation: (last.sim || !!last.xs) && !last.warn && !(last.xa && !last.xs),
    warning_sources: warningSources(last),
    ...(last.xm === undefined ? {} : {
      experimental: { enabled: last.xm, mq6: last.x6!, mq2: last.x2!, mq6_clear: last.xh6!, mq2_clear: last.xh2!,
        required: clamp(last.xr!, 1, 100), temp_c: last.xt!, warmup_s: clamp(last.xw!, 0, 3600) },
    }),
    baselines: { mq6: last.b6, mq2: last.b2 },
    thresholds: { mq6: last.t6, mq2: last.t2 },
    // no valve or relay hardware on this board
    valve: { reported: "unknown" as const, mode: "simulated" as const },
    readings: batch.map((s) => {
      const dhtOk = s.dht && s.t !== null && s.h !== null && inRange(s.t, -40, 85) !== null && inRange(s.h, 0, 100) !== null;
      return {
        seq: s.seq, ts: s.at, uptime_ms: s.up,
        mq6: s.mq6, mq2: s.mq2,
        t: dhtOk ? s.t : null, h: dhtOk ? s.h : null,
        ir: s.ir,
        mq6_valid: s.mq6 > ADC_LOW_RAIL, mq2_valid: s.mq2 > ADC_LOW_RAIL, dht_valid: dhtOk,
        leds: { r: s.r, g: s.g, b: s.bl !== "off" },
        buzzer: s.bz, relay: null,
        status: s.st,
        blue_mode: s.bl, high_count: clamp(s.hc, 0, 100), high_required: clamp(s.hr, 1, 100),
        baseline_ready: s.cal === "ready",
        ...(s.xm === undefined ? {} : {
          exp: { enabled: s.xm, ready: !!s.xi, alarm: !!s.xa, count: clamp(s.xn!, 0, 100), temp_support: !!s.xts },
        }),
      };
    }),
  };
}

/** Takes the longest run from the front of `queue` that can travel in one upload (same batchKey, ≤ max). */
export function nextBatch(queue: Sample[], max = 60): Sample[] {
  if (!queue.length) return [];
  const k = batchKey(queue[0]!);
  let n = 0;
  while (n < queue.length && n < max && batchKey(queue[n]!) === k) n++;
  return queue.slice(0, n);
}
