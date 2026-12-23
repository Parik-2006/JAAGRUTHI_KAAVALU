import { describe, expect, it } from "vitest";
import { alertProvenance, bucketFor, coverageFromTimes, evidenceWindowMs, istDate, istMidnight, mean, median, parseRange, percent, ratio, uploadIntervalMs } from "@/lib/domain/analytics";
import { csvCell, toCsv } from "@/lib/domain/csv";

const S = 1000, MIN = 60 * S, H = 60 * MIN, D = 24 * H;

describe("reporting periods", () => {
  const now = new Date("2026-11-30T06:30:00Z");               // 12:00 IST
  it("presets end now and pick bucket sizes", () => {
    const r = parseRange({ range: "24h" }, now);
    expect(r.ok && r.value.from.toISOString()).toBe("2026-11-29T06:30:00.000Z");
    expect(r.ok && r.value.bucket).toBe("15 minutes");          // 24 h / 15 min = 96 buckets
    const w = parseRange({ range: "7d" }, now); expect(w.ok && w.value.bucket).toBe("1 hour");
    const m = parseRange({ range: "30d" }, now); expect(m.ok && m.value.bucket).toBe("1 day");
  });
  it("custom ranges are whole IST days, half-open, end date included", () => {
    const r = parseRange({ range: "custom", from: "2026-11-01", to: "2026-11-03" }, now);
    // IST midnight of 1 Nov = 31 Oct 18:30 UTC; end = IST midnight of 4 Nov = 3 Nov 18:30 UTC
    expect(r.ok && [r.value.from.toISOString(), r.value.to.toISOString()]).toEqual(["2026-10-31T18:30:00.000Z", "2026-11-03T18:30:00.000Z"]);
  });
  it("a custom range ending today stops at now", () => {
    const r = parseRange({ range: "custom", from: "2026-11-29", to: "2026-11-30" }, now);
    expect(r.ok && r.value.to.toISOString()).toBe(now.toISOString());
  });
  it.each([
    [{ range: "custom", from: "2026-11-05", to: "2026-11-01" }, "RANGE_INVALID"],      // end before start
    [{ range: "custom", from: "2026-02-31", to: "2026-03-02" }, "RANGE_INVALID"],      // impossible date
    [{ range: "custom", from: "2026-01-01", to: "2026-03-01" }, "RANGE_TOO_LONG"],     // 60 days
    [{ range: "custom", from: "2026-12-05", to: "2026-12-06" }, "RANGE_IN_FUTURE"],
    [{ range: "custom", from: "x", to: "2026-11-02" }, "RANGE_INVALID"],
    [{ range: "1y" }, "RANGE_INVALID"],
  ])("rejects %j", (input, code) => expect(parseRange(input, now)).toEqual({ ok: false, error: code }));
  it("IST date helpers round-trip across the UTC date line", () => {
    expect(istMidnight("2026-11-30")!.toISOString()).toBe("2026-11-29T18:30:00.000Z");
    expect(istDate(new Date("2026-11-29T18:30:00Z"))).toBe("2026-11-30");   // 00:00 IST
    expect(istDate(new Date("2026-11-29T18:29:59Z"))).toBe("2026-11-29");   // 23:59:59 IST
  });
  it("bucket thresholds", () => {
    expect(bucketFor(26 * H)).toBe("15 minutes");
    expect(bucketFor(26 * H + 1)).toBe("1 hour");
    expect(bucketFor(8 * D + 1)).toBe("1 day");
  });
});

describe("zero denominators and statistics", () => {
  it("never turns 'no data' into 0 %", () => {
    expect(ratio(0, 0)).toBeNull();
    expect(percent(0, 0)).toBeNull();
    expect(percent(1, 3)).toBe(33.3);
    expect(percent(0, 5)).toBe(0);
  });
  it("median and mean", () => {
    expect(median([])).toBeNull();
    expect(median([30, 10, 20])).toBe(20);
    expect(median([1, 2, 3, 10])).toBe(2.5);
    expect(mean([])).toBeNull();
    expect(mean([2, 4, 9])).toBe(5);
  });
});

describe("evidence window (shared with Home's offline rule)", () => {
  it("physical: upload = max(10 s, 4 x sample); G = max(90 s, 3 x upload)", () => {
    expect(uploadIntervalMs("physical", 2500)).toBe(10 * S);     // 4 x 2.5 s = 10 s
    expect(evidenceWindowMs("physical", 2500)).toBe(90 * S);     // max(90, 30) s
    expect(evidenceWindowMs("physical", 15_000)).toBe(180 * S);  // upload 60 s -> 3 x 60 = 180 s
    expect(evidenceWindowMs("virtual", null)).toBe(90 * S);
  });
});

describe("coverage from reading times (hand-computed)", () => {
  const G = 90 * S;
  it("readings every 10 s then a 300 s silence", () => {
    // Paired at 0. Readings at 0, 10, 20 s, then at 320 s. Window [0, 400 s).
    // 0->10, 10->20 covered (next reading); 20 covers 90 s -> 110; gap 110..320 (210 s);
    // 320 covers 90 s -> 410, clipped to 400 -> 80 s. Covered = 10 + 10 + 90 + 80 = 190 s.
    const r = coverageFromTimes([0, 10 * S, 20 * S, 320 * S], 0, 400 * S, G);
    expect(r.covered).toBe(190 * S);
    expect(r.total).toBe(400 * S);
    expect(r.gaps).toEqual([[110 * S, 320 * S]]);
  });
  it("no readings: nothing covered, one gap the size of the window (never 'monitored')", () => {
    expect(coverageFromTimes([], 0, 100 * S, G)).toEqual({ covered: 0, total: 100 * S, gaps: [[0, 100 * S]] });
  });
  it("a reading just before the window still counts for its evidence window", () => {
    // reading at -30 s covers until +60 s; window [0, 100 s) -> covered 60 s, gap 60..100
    const r = coverageFromTimes([-30 * S], 0, 100 * S, G);
    expect(r.covered).toBe(60 * S);
    expect(r.gaps).toEqual([[60 * S, 100 * S]]);
  });
  it("duplicate timestamps are not double-counted", () => {
    const r = coverageFromTimes([0, 0, 0], 0, 1000 * S, G);
    expect(r.covered).toBe(90 * S);
  });
  it("one reading does not prove a whole day was monitored", () => {
    const r = coverageFromTimes([0], 0, D, G);
    expect(r.covered).toBe(90 * S);
  });
});

describe("alert provenance", () => {
  it("separates real, device test mode and practice", () => {
    expect(alertProvenance({ isSimulation: true })).toBe("practice");
    expect(alertProvenance({ isSimulation: false, details: { software_simulation: true } })).toBe("test_mode");
    expect(alertProvenance({ isSimulation: false, details: {} })).toBe("real");
  });
});

describe("CSV", () => {
  it("quotes, escapes and neutralises formulas in text only", () => {
    expect(csvCell('a,b "c"')).toBe('"a,b ""c"""');
    expect(csvCell("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(csvCell("+91 98")).toBe("'+91 98");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell("\tx")).toBe("'\tx");
    expect(csvCell(-5)).toBe("-5");                              // numbers stay numbers
    expect(csvCell(null)).toBe("");
    expect(csvCell(new Date("2026-11-30T00:00:00Z"))).toBe("2026-11-30T00:00:00.000Z");
    expect(csvCell("line1\nline2")).toBe('"line1\nline2"');
  });
  it("neutralises formula triggers after leading whitespace, line breaks and full-width forms", () => {
    for (const v of [" =1+1", "   @SUM(A1)", " =cmd", "　+1", "\n=1", "\r=1", "＝1+1", "＋1", "－1", "＠x", " \t-2"]) {
      expect(csvCell(v).replace(/^"/, "").startsWith("'"), JSON.stringify(v)).toBe(true);
    }
    // ordinary text, including text that merely contains these characters, is left alone
    expect(csvCell("Asha Rao")).toBe("Asha Rao");
    expect(csvCell("a=b")).toBe("a=b");
    expect(csvCell("ಕನ್ನಡ - ಹಿಂದಿ")).toBe("ಕನ್ನಡ - ಹಿಂದಿ");
    expect(csvCell(" plain")).toBe(" plain");
  });
  it("adds a BOM and CRLF rows", () => {
    expect(toCsv(["a", "b"], [[1, "ಕನ್ನಡ"]])).toBe("﻿a,b\r\n1,ಕನ್ನಡ\r\n");
  });
});
