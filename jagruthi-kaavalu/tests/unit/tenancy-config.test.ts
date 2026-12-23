import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TENANT_SCHEMA_VERSION } from "@/lib/server/tenancy/version";

// The router refuses household databases at any other version, so a new supabase/tenant/NNNN_*.sql file
// without a matching TENANT_SCHEMA_VERSION bump (or the reverse) would lock every household out.
describe("household-database schema version", () => {
  it("equals the highest supabase/tenant/NNNN_*.sql, and the files are numbered without gaps", () => {
    const nums = fs.readdirSync(path.join(process.cwd(), "supabase", "tenant"))
      .map((f) => /^(\d{4})_.+\.sql$/.exec(f)?.[1]).filter((x): x is string => !!x).map(Number).sort((a, b) => a - b);
    expect(nums.length).toBeGreaterThan(0);
    expect(nums).toEqual(nums.map((_, i) => i + 1));
    expect(TENANT_SCHEMA_VERSION).toBe(nums[nums.length - 1]);
  });
});

// Phase 5.1: failures to reach a household database must become TENANT_UNAVAILABLE (503, honest "household
// data unavailable"), never a raw error. Query errors (bugs, permission problems inside a transaction) are not.
describe("household-database connection failure classification", () => {
  it("treats connection-level failures as unavailability and query errors as errors", async () => {
    const { isConnectionError } = await import("@/lib/server/tenancy/pools");
    for (const code of ["ECONNREFUSED", "ECONNRESET", "CONNECT_TIMEOUT", "CONNECTION_CLOSED", "57P01", "57P02", "57P03", "3D000", "28P01", "28000", "55000", "53300", "08006", "08001"])
      expect(isConnectionError({ code }), code).toBe(true);
    for (const code of ["42501", "23505", "P0001", "42P01", "22P02", undefined])
      expect(isConnectionError({ code }), String(code)).toBe(false);
    expect(isConnectionError(null)).toBe(false);
  });
});
