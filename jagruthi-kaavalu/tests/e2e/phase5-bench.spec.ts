import fs from "node:fs";
import os from "node:os";
import { createHash, randomBytes } from "node:crypto";
import postgres from "postgres";
import { expect, test } from "@playwright/test";
import { hashPassword } from "../../src/lib/server/crypto";
import { PASSWORD } from "./helpers";

/* Phase 5 performance measurement (BENCH=1 only; run ALONE, no other suites). Production build
 * (`next start`), isolated jk_e2e database (shared tenancy mode), one synthetic household with a
 * history of synthetic incidents. Measures what a phone does repeatedly: the 4 s status poll, the
 * alerts list, readiness, incident detail, and full page loads. Timings are wall-clock from the test
 * process on the same machine (no network latency), so they show server + database cost only. */
test.skip(!process.env.BENCH, "set BENCH=1 to run the Phase 5 benchmark");
test.describe.configure({ timeout: 900_000 });
// BENCH_OUT (Phase 5.1): write a later run to its own file instead of replacing the recorded Phase 5 results
const OUT = process.env.BENCH_OUT || "docs/database/benchmarks/phase5-household-benchmark.json";
const sql = postgres(process.env.E2E_DATABASE_URL ?? "", { onnotice: () => {}, max: 2 });
test.afterAll(async () => { await sql.end(); });

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]!;
  const r = (v: number) => Math.round(v * 10) / 10;
  return { n: s.length, median: r(q(0.5)), p95: r(q(0.95)), min: r(s[0]!), max: r(s[s.length - 1]!) };
};

test("benchmark", async ({ page }) => {
  const tag = Date.now().toString(36);
  const email = `bench.${tag}@p5bench.test`;
  const [u] = await sql`insert into auth.users (email, email_confirmed_at, raw_user_meta_data) values (${email}, now(), ${sql.json({ full_name: "Bench (synthetic)" })}) returning id`;
  await sql`insert into local_auth.credentials (user_id, password_hash) values (${u!.id}, ${await hashPassword(PASSWORD)})`;
  const [h] = await sql`insert into public.households (name, created_by, is_demonstration) values ('Bench household (synthetic)', ${u!.id}, true) returning id`;
  const hid = h!.id as string;
  await sql`insert into public.household_members (household_id, user_id, role) values (${hid}, ${u!.id}, 'admin')`;
  const [d] = await sql`insert into public.devices (serial, kind, household_id, state, paired_at, last_seen_at, name) values (${"JK-B" + randomBytes(3).toString("hex").toUpperCase()}, 'physical', ${hid}, 'active', now(), now(), 'Bench sensor') returning id`;
  await sql`insert into public.device_credentials (device_id, secret_hash) values (${d!.id}, ${createHash("sha256").update(randomBytes(8)).digest("hex")})`;
  await sql`insert into public.device_status (device_id, household_id, valve_reported, mq6_valid, mq2_valid, warming_up) values (${d!.id}, ${hid}, 'open', true, true, false)`;
  // 200 resolved synthetic incidents over 60 days, each with an acknowledgement, plus one active
  await sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation, status, started_at, resolved_at)
    select ${hid}, ${d!.id}, ((array['POSSIBLE_LEAK','SENSOR_FAULT','DEVICE_OFFLINE'])[1 + g % 3])::public.alert_type, (case when g % 3 = 0 then 'critical' else 'warning' end)::public.alert_severity, false, 'resolved',
           now() - (g * interval '7 hours'), now() - (g * interval '7 hours') + interval '20 minutes' from generate_series(1, 200) g`;
  await sql`insert into public.alert_acknowledgements (alert_id, user_id) select id, ${u!.id} from public.alert_events where household_id = ${hid}`;
  const [active] = await sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation) values (${hid}, ${d!.id}, 'SENSOR_FAULT', 'warning', false) returning id`;

  await page.goto("/auth/login");
  const origin = new URL(page.url()).origin;
  expect((await page.request.post("/api/auth/login", { data: { email, password: PASSWORD }, headers: { origin } })).ok()).toBeTruthy();
  for (const tour of ["home", "alerts", "history", "help", "profile", "practice"]) await page.request.post("/api/me/tutorials", { data: { tour, step: 0, completed: true }, headers: { origin } });

  const N = 60;
  const api = async (path: string) => {
    for (let i = 0; i < 5; i++) await page.request.get(path);   // warm-up (compile caches, pool)
    const xs: number[] = [];
    for (let i = 0; i < N; i++) { const t = performance.now(); const r = await page.request.get(path); xs.push(performance.now() - t); expect(r.ok(), path).toBeTruthy(); }
    return stats(xs);
  };
  const R: Record<string, unknown> = {
    generatedAt: new Date().toISOString(), label: process.env.BENCH_LABEL ?? "Phase 5", commit: process.env.BENCH_COMMIT ?? null, node: process.version, cpu: os.cpus()[0]?.model, cores: os.cpus().length, memoryGb: Math.round(os.totalmem() / 1e9),
    mode: "production build (next start), shared tenancy mode, jk_e2e, 1 synthetic household, 201 incidents (200 resolved + 1 active)",
    unit: "milliseconds, wall-clock from the test process (same machine)", requestsPerEndpoint: N,
  };
  R.api = {
    "GET /api/household/status (4 s poll)": await api("/api/household/status"),
    "GET /api/household/alerts (limit 40)": await api("/api/household/alerts"),
    "GET /api/household/alerts?limit=200": await api("/api/household/alerts?limit=200"),
    "GET /api/household/readiness": await api("/api/household/readiness"),
    "GET /api/alerts/[id] (detail + timeline)": await api(`/api/alerts/${active!.id}`),
  };
  const pages: Record<string, unknown> = {};
  for (const p of ["/app", "/app/alerts", `/app/alerts/${active!.id}`, "/app/history?range=month", "/app/help", "/app/practice", "/app/profile"]) {
    const xs: number[] = [];
    for (let i = 0; i < 12; i++) {
      await page.goto(p);   // warm
      const t = performance.now(); await page.goto(p, { waitUntil: "load" }); xs.push(performance.now() - t);
    }
    pages[`${p} (navigation to load event)`] = stats(xs);
  }
  R.pages = pages;
  // the status poll's cost per phone per hour at the 4 s interval
  R.pollRequestsPerPhonePerHour = 3600 / 4;
  fs.mkdirSync("docs/database/benchmarks", { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(R, null, 2) + "\n");
  console.log(JSON.stringify(R, null, 2));
  await sql`update public.alert_events set status = 'resolved', resolved_at = now() where household_id = ${hid} and status = 'active'`;
});
