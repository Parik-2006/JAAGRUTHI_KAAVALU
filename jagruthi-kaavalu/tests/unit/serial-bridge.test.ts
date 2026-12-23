import { describe, expect, it } from "vitest";
import { nextBatch, parseLine, telemetryBody, type Sample } from "../../scripts/bridge/protocol";
import { telemetrySchema } from "@/lib/schemas/device";

// A line exactly as firmware/jk_live_usb prints it
const LINE = '@JK {"v":1,"fw":"jk-usb-1.0.0","boot":"1a2b3c4d","seq":7,"up":17600,"int":2500,"mq6":0,"mq2":0,"b6":0,"b2":0,"t6":0,"t2":0,' +
  '"t":27.40,"h":61.20,"dht":true,"ir":true,"g":true,"r":false,"bl":"blinking","bz":false,"hc":0,"hr":3,"cal":"waiting","sim":false,"warn":false,"st":"WAITING_FOR_BASELINE"}';

describe("USB serial bridge protocol", () => {
  it("parses a firmware line and rejects cut or foreign lines", () => {
    expect(parseLine(LINE)).toMatchObject({ seq: 7, mq6: 0, bl: "blinking", cal: "waiting" });
    expect(parseLine(LINE.slice(0, 80))).toBeNull();
    expect(parseLine("MQ-6 ADC       : 312")).toBeNull();
    expect(parseLine(LINE.replace('"mq6":0', '"mq6":5000'))).toBeNull();
  });

  it("maps readings onto the existing telemetry API, which accepts them", () => {
    const s: Sample = { ...parseLine(LINE)!, at: Date.parse("2026-12-16T10:00:00Z") };
    const body = telemetryBody([s]);
    expect(telemetrySchema.safeParse(body).success).toBe(true);
    expect(body).toMatchObject({
      boot_id: "usb-1a2b3c4d", warming_up: true, local_warning: false, software_simulation: false,
      valve: { reported: "unknown", mode: "simulated" },
    });
    // ADC 0 = bottom rail: reported as invalid (no fake value), LEDs as driven by the firmware
    expect(body.readings[0]).toMatchObject({ mq6_valid: false, leds: { r: false, g: true, b: true }, blue_mode: "blinking", baseline_ready: false, high_count: 0 });
  });

  it("marks the firmware's '1' simulation as a software simulation with a local warning", () => {
    const s: Sample = { ...parseLine(LINE.replace('"sim":false', '"sim":true').replace('"r":false', '"r":true').replace('"bz":false', '"bz":true'))!, at: Date.now() };
    expect(telemetryBody([s])).toMatchObject({ local_warning: true, software_simulation: true });
  });

  it("keeps the real sample time of readings uploaded late (outage backlog)", () => {
    const base = parseLine(LINE)!;
    const sent = Date.parse("2026-12-16T10:08:00Z");
    // two readings taken 8 minutes before the upload
    const batch: Sample[] = [0, 1].map((i) => ({ ...base, seq: 10 + i, up: 50_000 + i * 2500, at: sent - 480_000 + i * 2500 }));
    const body = telemetryBody(batch, sent);
    for (const r of body.readings) {
      // the server's estimate: receivedAt - (batch uptime - reading uptime), with receivedAt ≈ sent
      const fromUptime = sent - (body.uptime_ms - r.uptime_ms);
      expect(Math.abs(r.ts - fromUptime)).toBeLessThan(1000);
    }
  });

  it("uses the boot id the bridge assigned, and never mixes boots in one upload", () => {
    const a: Sample = { ...parseLine(LINE)!, at: 1, bootId: "usb-1a2b3c4d-mabc123" };
    expect(telemetryBody([a]).boot_id).toBe("usb-1a2b3c4d-mabc123");
    expect(telemetrySchema.shape.boot_id.safeParse("usb-1a2b3c4d-mabc1234-12").success).toBe(true);
    expect(nextBatch([a, { ...a, bootId: "usb-1a2b3c4d-mabc123-1" }])).toHaveLength(1);
  });

  it("never mixes samples of different boots or calibration states in one upload", () => {
    const a = { ...parseLine(LINE)!, at: 1 };
    const b = { ...a, seq: 8, cal: "ready" as const, b6: 300, b2: 700, t6: 400, t2: 910 };
    expect(nextBatch([a, a, b, b])).toHaveLength(2);
    expect(nextBatch([b, { ...b, boot: "ffffffff" }])).toHaveLength(1);
  });
});
