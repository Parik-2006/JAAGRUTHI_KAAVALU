import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parseLine, telemetryBody, type FirmwareLine, type Sample } from "../../scripts/bridge/protocol";
import { telemetrySchema } from "@/lib/schemas/device";

/* The Wi-Fi firmware builds the upload itself (firmware/jk_live_usb/telemetry_body.h). It must say exactly
 * what the USB bridge would have said for the same readings, so both paths are stored the same way. */
const hasGpp = spawnSync("g++", ["--version"]).status === 0;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-uplink-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const BASE: FirmwareLine = {
  v: 1, fw: "jk-live-1.2.0", boot: "1a2b3c4d", seq: 7, up: 600_000, int: 2500, mq6: 312, mq2: 900, b6: 300, b2: 880, t6: 400, t2: 1144,
  t: 27.4, h: 61.25, dht: true, ir: true, g: true, r: false, bl: "blinking", bz: false, hc: 0, hr: 3, cal: "ready",
  sim: false, warn: false, st: "BELOW_TEST_THRESHOLDS",
  xm: true, xi: true, xa: false, xn: 0, xr: 3, x6: 700, x2: 1800, xh6: 650, xh2: 1650, xt: 30, xts: false, xw: 120, xs: false,
};
const NOW_UP = 700_000, NOW = Date.parse("2026-12-17T06:00:00.045Z");
const CAL = { waiting: "CAL_WAITING", calibrating: "CAL_CALIBRATING", ready: "CAL_READY", failed: "CAL_FAILED" };

const cases: Record<string, Partial<FirmwareLine>[]> = {
  "normal readings in one batch": [{}, { seq: 8, up: 602_500, ir: false, bl: "off", mq6: 320 }],
  "not calibrated, sensor and DHT disconnected": [{ cal: "waiting", b6: 0, b2: 0, t6: 0, t2: 0, mq6: 0, dht: false, t: null, h: null, xi: false, st: "WAITING_FOR_BASELINE" }],
  "real alarm": [{ warn: true, r: true, bz: true, hc: 3, st: "GAS_SENSOR_WARNING" }],
  "simulation only": [{ sim: true, r: true, bz: true, st: "SIMULATED_GAS_LEAKAGE" }],
  "real alarm during a simulation stays real": [{ sim: true, warn: true, r: true, bz: true, hc: 3, st: "GAS_SENSOR_WARNING" }],
  "experimental anomaly": [{ xa: true, xn: 3, xts: true, r: true, bz: true, st: "EXPERIMENTAL_ANOMALY" }],
  "experimental self-test": [{ xa: true, xs: true, xn: 3, r: true, bz: true, st: "EXPERIMENTAL_SELF_TEST" }],
};

const cSample = (s: FirmwareLine) => `{${s.seq}u,${s.up}u,${s.mq6},${s.mq2},${s.b6},${s.b2},${s.t6},${s.t2},${(s.t ?? 0).toFixed(2)}f,${(s.h ?? 0).toFixed(2)}f,` +
  `"${s.st}",${s.xn},${s.hc},${CAL[s.cal]},${s.dht},${s.ir},${s.r},${s.bl !== "off"},${s.sim},${s.warn},${s.xm},${s.xi},${s.xa},${s.xts},${s.xs}}`;

describe.skipIf(!hasGpp)("Wi-Fi uplink body (firmware C++) equals the USB bridge body", () => {
  const lines = Object.values(cases).map((c) => c.map((p) => ({ ...BASE, ...p })));
  const src = `#include "telemetry_body.h"
using namespace jkw;
int main(){ static char b[11000]; Fixed f{"${BASE.fw}","wifi-${BASE.boot}",2500,3,700,1800,650,1650,3,30.0f,120};
${lines.map((ls) => `{ Sample s[]={${ls.map(cSample).join(",")}}; if(!buildBody(b,sizeof b,f,s,${ls.length},${NOW_UP}u,${NOW}ULL,-55)) return 1; puts(b); }`).join("\n")}
{ Sample s[]={${cSample(BASE)}}; if(!buildBody(b,sizeof b,f,s,1,${NOW_UP}u,0,0)) return 1; puts(b); }
{ Sample w{4294967295u,4294967295u,4095,4095,4095,4095,4095,4095,-39.99f,100.0f,"GAS_SENSOR_WARNING_LONG_",100,100,CAL_CALIBRATING,true,false,false,false,false,false,false,false,false,false,false};
  Sample s[20]; for(auto& x: s) x=w; if(!buildBody(b,sizeof b,f,s,20,4294967295u,${NOW}ULL,-100)) return 2; if(buildBody(b,500,f,s,20,1u,0,0)) return 3; }
}`;
  fs.writeFileSync(path.join(dir, "t.cpp"), src);
  const exe = path.join(dir, "t.exe");
  const build = spawnSync("g++", ["-std=c++14", "-Wall", "-Wextra", "-I", "firmware/jk_live_usb", path.join(dir, "t.cpp"), "-o", exe], { encoding: "utf8" });
  const run = build.status === 0 ? spawnSync(exe, { encoding: "utf8" }) : null;
  const out = (run?.stdout ?? "").trim().split(/\r?\n/);

  it("compiles, and a full batch of the largest values fits the buffer", () => {
    expect(build.stderr).toBe("");
    expect(run?.status).toBe(0);
  });

  Object.keys(cases).forEach((name, i) => it(name, () => {
    const body = JSON.parse(out[i]!);
    const samples: Sample[] = lines[i]!.map((l) => ({ ...parseLine("@JK " + JSON.stringify(l))!, at: NOW - (NOW_UP - l.up), bootId: `wifi-${l.boot}` }));
    expect(telemetrySchema.safeParse(body).success).toBe(true);
    expect(body).toEqual({ ...telemetryBody(samples, NOW), rssi_dbm: -55 });
  }));

  it("omits the sample time until the clock is synchronised", () => {
    const body = JSON.parse(out[Object.keys(cases).length]!);
    expect(telemetrySchema.safeParse(body).success).toBe(true);
    expect(body.readings[0].ts).toBeUndefined();
    expect(body.rssi_dbm).toBeUndefined();
  });

  it("the bridge recognises who uploads", () => {
    expect(parseLine("@JK " + JSON.stringify({ ...BASE, net: "wifi" }))?.net).toBe("wifi");
    expect(parseLine("@JK " + JSON.stringify({ ...BASE, net: "x" }))).toBeNull();
  });
});
