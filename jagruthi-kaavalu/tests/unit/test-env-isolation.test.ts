import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { INSTALLATION_ONLY_KEYS, loadEnv, loadTestEnv } from "../../scripts/env";
import { assertSafeAdminTarget } from "@/lib/server/tenancy/config";

/* Phase 5.2: after the owner's jk_dev adoption, .env.local holds the actual installation's operator
 * connections, credential-encryption keys and TENANCY_ALLOW_PROTECTED=jk_dev. Test runners load
 * .env.local for TEST_DATABASE_URL; they must never inherit those installation-only settings, or the
 * guard that keeps test tooling away from jk_dev would be switched off. */
const KEYS = [...INSTALLATION_ONLY_KEYS, "TENANCY_MODE", "TEST_DATABASE_URL", "JK_ENV_PROBE"];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
afterEach(() => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

function envFile() {
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "jk-env-")), ".env.local");
  fs.writeFileSync(p, [
    "TEST_DATABASE_URL=postgres://postgres:x@localhost:5432/jk_test",
    "JK_ENV_PROBE=kept",
    "TENANCY_MODE=database",
    "TENANCY_ALLOW_PROTECTED=jk_dev",
    "MIGRATION_DATABASE_URL=postgres://postgres:x@localhost:5432/jk_dev",
    "MAINTENANCE_DATABASE_URL=postgres://jk_worker:x@localhost:5432/jk_dev",
    "PROVISIONER_DATABASE_URL=postgres://jk_provisioner:x@localhost:5432/jk_dev",
    "TENANT_SECRET_KEYS=v1:AAAA", "TENANT_SECRET_ACTIVE_KEY=v1",
  ].join("\r\n"));
  return p;
}

describe("test runners never inherit the actual installation's settings", () => {
  it("keeps test settings, empties installation-only keys and forces shared mode", () => {
    for (const k of KEYS) delete process.env[k];
    loadTestEnv(envFile());
    expect(process.env.TEST_DATABASE_URL).toContain("/jk_test");
    expect(process.env.JK_ENV_PROBE).toBe("kept");
    expect(process.env.TENANCY_MODE).toBe("shared");
    for (const k of INSTALLATION_ONLY_KEYS) expect(process.env[k], k).toBe("");
  });

  it("a child process's loadEnv() cannot bring them back (defined, even empty, is never overwritten)", () => {
    for (const k of KEYS) delete process.env[k];
    const f = envFile();
    loadTestEnv(f);
    loadEnv(f);
    expect(process.env.TENANCY_ALLOW_PROTECTED).toBe("");
    expect(process.env.MAINTENANCE_DATABASE_URL).toBe("");
  });

  it("so the jk_dev guard stays closed in a test process", () => {
    for (const k of KEYS) delete process.env[k];
    loadTestEnv(envFile());
    expect(() => assertSafeAdminTarget("postgres://postgres:x@localhost:5432/jk_dev", process.env, "test")).toThrow();
  });
});
