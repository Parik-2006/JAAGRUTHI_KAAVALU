import { describe, expect, it } from "vitest";
import { baselineFrom, initialDetector, step, thresholdFor } from "@/lib/domain/detection";

describe("experimental detection (mirrors firmware)", () => {
  it("reproduces the recorded thresholds", () => {
    expect(thresholdFor(239)).toBe(339);   // +100 minimum
    expect(thresholdFor(775)).toBe(1007);  // +30 % (232)
  });
  it("averages baseline samples", () => {
    expect(baselineFrom([230, 240, 250])).toBe(240);
  });
  it("needs three consecutive abnormal samples", () => {
    let s = initialDetector();
    const out: boolean[] = [];
    for (const v of [400, 400, 240, 400, 400, 400]) { const r = step(s, v, 775); s = r.state; out.push(r.warning); }
    expect(out).toEqual([false, false, false, false, false, true]);
  });
  it("does not trigger on values at the threshold", () => {
    let s = initialDetector();
    for (let i = 0; i < 5; i++) s = step(s, 339, 1007).state;
    expect(s.warning).toBe(false);
  });
  it("flags a disconnected sensor as fault without counting it as normal", () => {
    let s = initialDetector();
    s = step(s, 400, 775).state; s = step(s, 400, 775).state;
    const r = step(s, 0, 775);
    expect(r.fault).toBe(true);
    expect(r.state.mq6.consecutive).toBe(2);
  });
  it("treats upper-rail saturation as abnormal", () => {
    let s = initialDetector(); let r;
    for (let i = 0; i < 3; i++) { r = step(s, 239, 4095); s = r.state; }
    expect(r!.warning).toBe(true);
    expect(r!.mq2Validity).toBe("saturated_high");
  });
  it("detects a stuck sensor", () => {
    let s = initialDetector(); let r;
    for (let i = 0; i < 14; i++) { r = step(s, 239, 781); s = r.state; }
    expect(r!.mq2Validity).toBe("stuck");
    expect(r!.fault).toBe(true);
  });
  it("latches until both sensors are normal", () => {
    let s = initialDetector();
    for (let i = 0; i < 3; i++) s = step(s, 400, 775).state;
    expect(s.warning).toBe(true);
    s = step(s, 400, 775).state; expect(s.warning).toBe(true);
    const r = step(s, 240, 775); expect(r.warning).toBe(false); expect(r.clearedNow).toBe(true);
  });
});
