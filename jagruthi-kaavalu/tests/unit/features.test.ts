import { describe, expect, it } from "vitest";
import { deriveFeatures, driftPerDay } from "@/lib/domain/features";

const s = (i: number, mq6: number | null) => ({ at: new Date(2026, 0, 1, 0, 0, i).toISOString(), mq6, mq2: 775, t: 27, h: 44, mq6Baseline: 239, mq2Baseline: 775 });

describe("derived features", () => {
  it("computes deviation, rate of change and moving average", () => {
    const f = deriveFeatures([s(0, 239), s(1, 263), s(2, 287)], 2);
    expect(f[1]!.mq6Dev).toBe(10);
    expect(f[2]!.mq6Roc).toBe(24);
    expect(f[2]!.mq6Ma).toBe(275);
    expect(f[0]!.mq6Roc).toBeNull();
  });
  it("tolerates missing values", () => {
    const f = deriveFeatures([s(0, null), s(1, 240)], 2);
    expect(f[0]!.mq6Dev).toBeNull();
    expect(f[1]!.mq6Roc).toBeNull();
  });
  it("estimates baseline drift per day", () => {
    expect(driftPerDay([{ at: "2026-01-01T00:00:00Z", v: 239 }, { at: "2026-01-03T00:00:00Z", v: 245 }])).toBe(3);
    expect(driftPerDay([{ at: "2026-01-01T00:00:00Z", v: 239 }])).toBeNull();
  });
});
