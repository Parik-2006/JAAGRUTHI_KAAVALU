import { z } from "zod";

const adc = z.number().int().min(0).max(4095).nullable();

export const readingSchema = z.object({
  seq: z.number().int().min(0),
  ts: z.number().int().positive().optional(),          // epoch ms from NTP, if synced
  uptime_ms: z.number().int().min(0),                  // always sent; used when clock is not trusted
  mq6: adc, mq2: adc,
  t: z.number().min(-40).max(85).nullable(),
  h: z.number().min(0).max(100).nullable(),
  ir: z.boolean().nullable(),
  mq6_valid: z.boolean(), mq2_valid: z.boolean(), dht_valid: z.boolean(),
  leds: z.object({ r: z.boolean(), g: z.boolean(), b: z.boolean() }).optional(),
  buzzer: z.boolean().nullable().optional(),
  relay: z.boolean().nullable().optional(),
  status: z.string().max(24).optional(),
  // Live hardware dashboard (optional: older firmware omits them and they are stored as NULL)
  blue_mode: z.enum(["off", "on", "blinking"]).optional(),
  high_count: z.number().int().min(0).max(100).optional(),
  high_required: z.number().int().min(1).max(100).optional(),
  baseline_ready: z.boolean().optional(),
  // Provisional experimental anomaly detection (firmware 1.1.0+; optional)
  exp: z.object({
    enabled: z.boolean(), ready: z.boolean(), alarm: z.boolean(),
    count: z.number().int().min(0).max(100), temp_support: z.boolean(),
  }).optional(),
});

export const telemetrySchema = z.object({
  boot_id: z.string().min(1).max(32).regex(/^[A-Za-z0-9_-]+$/),
  firmware_version: z.string().max(24),
  uptime_ms: z.number().int().min(0),
  rssi_dbm: z.number().int().min(-120).max(0).optional(),
  sample_interval_ms: z.number().int().min(500).max(60000),
  warming_up: z.boolean(),
  local_warning: z.boolean(),
  software_simulation: z.boolean(),
  baselines: z.object({ mq6: z.number().int(), mq2: z.number().int() }),
  thresholds: z.object({ mq6: z.number().int(), mq2: z.number().int() }),
  valve: z.object({ reported: z.enum(["open", "closed", "unknown"]), mode: z.enum(["simulated", "physical"]) }),
  session_id: z.string().uuid().optional(),
  readings: z.array(readingSchema).min(0).max(120),
  // which firmware rules drive the local alarm (red LED + buzzer); optional for older firmware
  warning_sources: z.array(z.enum(["relative", "experimental", "experimental_self_test", "simulation"])).max(4).optional(),
  // experimental thresholds in force on the device (firmware 1.1.0+)
  experimental: z.object({
    enabled: z.boolean(),
    mq6: z.number().int().min(0).max(4095), mq2: z.number().int().min(0).max(4095),
    mq6_clear: z.number().int().min(0).max(4095), mq2_clear: z.number().int().min(0).max(4095),
    required: z.number().int().min(1).max(100), temp_c: z.number().min(-40).max(125), warmup_s: z.number().int().min(0).max(3600),
  }).optional(),
});
export type Telemetry = z.infer<typeof telemetrySchema>;

export const deviceEventSchema = z.object({
  boot_id: z.string().min(1).max(32),
  uptime_ms: z.number().int().min(0),
  event: z.enum(["warning_raised", "warning_cleared", "sensor_fault", "sensor_ok", "dht_failure", "dht_ok",
                 "local_isolation", "manual_shutoff", "manual_restore", "boot", "baseline_updated"]),
  software_simulation: z.boolean().default(false),
  detail: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
});

export const commandAckSchema = z.object({
  command_id: z.string().uuid(),
  nonce: z.string().min(8).max(128),
  result: z.enum(["executed", "failed"]),
  relay_state: z.boolean().nullable(),
  valve_mode: z.enum(["simulated", "physical"]),
  reason: z.string().max(80).optional(),
});
