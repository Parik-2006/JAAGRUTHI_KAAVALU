/* Phase 5.2: one command for daily local use. It runs only existing commands:
 *
 *   npm run dev:all              preflight checks, then the web application (next dev), the maintenance
 *                                worker and a 5-minute offline-device / push-retry tick. Ctrl+C stops all.
 *   npm run dev:all -- --check   preflight checks only (starts nothing)
 *   npm run dev:status           what is running, preflight result, household databases and maintenance
 *   npm run dev:stop             stops the processes a running dev:all started (from another terminal)
 *
 * Processes started:
 *   web     `npm run dev -- -p <APP_URL port>`    (Next.js, always on the APP_URL port, default 3000, even if PORT is set)
 *   worker  `npm run tenancy -- worker`           database mode: provisioning, device jobs, hourly rollups, platform sync
 *           `npm run analytics:rollup -- --watch` shared mode: hourly rollups
 *   tick    GET /api/cron/offline-check every 5 minutes with CRON_SECRET (DEVICE_OFFLINE alerts, due push retries)
 *
 * Never runs migrations, resets or seeds; never prints a secret or a connection string; registers no Windows
 * service or scheduled task. A lock file (.data/dev-all.json, git-ignored) prevents a second copy. */
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import postgres from "postgres";
import { loadEnv } from "./env";

loadEnv();
const cmd = process.argv[2] ?? "start";
const LOCK = path.join(".data", "dev-all.json");
const TICK_MS = 5 * 60_000;
const env = process.env;
const mode = (env.TENANCY_MODE ?? "shared") as "shared" | "database";
const appUrl = new URL(env.APP_URL ?? "http://localhost:3000");
const port = Number(appUrl.port || 3000);
const isWin = process.platform === "win32";

type Check = { level: "ok" | "warn" | "fail"; text: string };
const checks: Check[] = [];
const ok = (text: string) => checks.push({ level: "ok", text });
const warn = (text: string) => checks.push({ level: "warn", text });
const bad = (text: string) => checks.push({ level: "fail", text });
const who = (url: string | undefined) => { try { return url ? `${decodeURIComponent(new URL(url).username)}@${new URL(url).pathname.slice(1)}` : "?"; } catch { return "invalid URL"; } };

function readLock(): { pid: number; children: Record<string, number>; started: string } | null {
  try { return JSON.parse(fs.readFileSync(LOCK, "utf8")); } catch { return null; }
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } };
const portFree = (p: number) => new Promise<boolean>((resolve) => {
  const s = net.createServer().once("error", () => resolve(false)).once("listening", () => s.close(() => resolve(true)));
  s.listen(p, "0.0.0.0");
});

async function preflight(forStart: boolean) {
  // 1. configuration (names only, never values)
  const required = ["DATABASE_URL", "SESSION_SECRET", "APP_URL", "AUTH_MODE"];
  if (mode === "database") required.push("MAINTENANCE_DATABASE_URL", "PROVISIONER_DATABASE_URL", "TENANT_SECRET_KEYS", "TENANT_SECRET_ACTIVE_KEY");
  const missing = required.filter((k) => !env[k]);
  if (missing.length) bad(`missing settings in .env.local: ${missing.join(", ")}`); else ok(`configuration present (tenancy mode ${mode})`);
  if ((env.SESSION_SECRET ?? "").length < 32) bad("SESSION_SECRET must be at least 32 characters");
  if (!env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) warn("Web Push keys not set: push is off (in-app alerts still work). Generate with `npm run vapid`");
  if (!env.CRON_SECRET) warn("CRON_SECRET not set: the 5-minute offline-device / push-retry tick is off");
  if (mode === "database" && /\/jk_dev$/.test(new URL(env.MAINTENANCE_DATABASE_URL ?? "postgres://x/x").pathname) && env.TENANCY_ALLOW_PROTECTED !== "jk_dev")
    bad("TENANCY_ALLOW_PROTECTED=jk_dev is needed for the worker (jk_dev is the control plane)");

  // 2. PostgreSQL and the runtime identity
  if (env.DATABASE_URL) {
    const sql = postgres(env.DATABASE_URL, { max: 1, connect_timeout: 5, onnotice: () => {} });
    try {
      const [r] = await sql`select session_user::text u, rolsuper s from pg_roles where rolname = session_user`;
      if (r!.s) warn(`the web application connects as a SUPERUSER (${r!.u}); see docs/setup/FINAL_DATABASE_ADOPTION_RUNBOOK.md Part B`);
      else ok(`PostgreSQL reachable; web application login ${r!.u} (restricted)`);
    } catch (e) {
      const code = (e as { code?: string }).code;
      bad(code === "ECONNREFUSED" ? "PostgreSQL is not running (start the 'postgresql-x64-16' service)" : `cannot connect with DATABASE_URL (${code ?? "error"})`);
    } finally { await sql.end({ timeout: 2 }); }
  }

  // 3. schema version and recorded tenancy mode (needs the owner connection, which can read jk_meta)
  const adminUrl = env.MIGRATION_DATABASE_URL;
  if (!adminUrl) warn("MIGRATION_DATABASE_URL not set: schema version not checked");
  else {
    const sql = postgres(adminUrl, { max: 1, connect_timeout: 5, onnotice: () => {} });
    try {
      const files = fs.readdirSync(path.join("supabase", "migrations")).filter((f) => f.endsWith(".sql"));
      const applied = new Set((await sql`select name from jk_meta.migrations`).map((r) => r.name as string));
      const pending = files.filter((f) => !applied.has(f));
      if (pending.length) bad(`database schema is behind the code: ${pending.length} migration(s) pending. Back up, then run \`npm run db:migrate\` (never db:reset)`);
      else ok(`database schema current (${applied.size} migrations)`);
      const [m] = await sql`select case when to_regclass('public.tenancy_settings') is null then null else (select mode from public.tenancy_settings limit 1) end as mode`;
      if (m?.mode && m.mode !== mode) bad(`TENANCY_MODE=${mode} but the control plane records '${m.mode}' (pages would answer 503 TENANCY_MODE_MISMATCH)`);
      else if (m?.mode) ok(`control plane records tenancy mode '${m.mode}'`);
    } catch (e) { bad(`schema check failed (${(e as { code?: string }).code ?? "error"})`); }
    finally { await sql.end({ timeout: 2 }); }
  }

  // 4. duplicates and the port
  const lock = readLock();
  if (lock && alive(lock.pid)) (forStart ? bad : ok)(`dev:all is already running (pid ${lock.pid}, since ${lock.started})${forStart ? ": use that one or `npm run dev:stop`" : ""}`);
  else if (await portFree(port)) ok(`port ${port} free`);
  else (forStart ? bad : warn)(`port ${port} is in use by another program (another \`npm run dev\`?)`);

  for (const c of checks) console.log(`${c.level === "ok" ? "  OK  " : c.level === "warn" ? " WARN " : " FAIL "} ${c.text}`);
  return !checks.some((c) => c.level === "fail");
}

function killTree(pid: number) {
  if (isWin) spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
  else try { process.kill(-pid, "SIGTERM"); } catch { /* gone */ }
}

function startChild(name: string, command: string): ChildProcess {
  const child = spawn(command, { shell: true, env: process.env, stdio: ["ignore", "pipe", "pipe"], detached: !isWin });
  const pipe = (stream: NodeJS.ReadableStream, out: NodeJS.WriteStream) => {
    let buf = "";
    stream.on("data", (d: Buffer) => {
      buf += d.toString();
      const lines = buf.split(/\r?\n/); buf = lines.pop() ?? "";
      for (const l of lines) if (l.trim()) out.write(`[${name}] ${l}\n`);
    });
  };
  pipe(child.stdout!, process.stdout); pipe(child.stderr!, process.stderr);
  return child;
}

async function start() {
  console.log("Jaagruthi Kaavalu: preflight");
  if (!(await preflight(true))) { console.error("\nNot started: fix the FAIL items above (docs/setup/FINAL_DAILY_STARTUP_GUIDE.md)."); process.exit(1); }
  if (cmd === "--check") return;

  const children: Record<string, ChildProcess> = {};
  children.web = startChild("web", `npm run dev -- -p ${port}`);   // pinned to APP_URL: a PORT variable from another project must not move it
  children.worker = startChild("worker", mode === "database" ? "npm run --silent tenancy -- worker" : "npm run --silent analytics:rollup -- --watch");
  fs.mkdirSync(".data", { recursive: true });
  fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, children: Object.fromEntries(Object.entries(children).map(([k, c]) => [k, c.pid])), started: new Date().toISOString() }));
  console.log(`\nStarted: web ${appUrl.origin} | worker (${mode} mode)${env.CRON_SECRET ? " | offline/push tick every 5 min" : ""}. Ctrl+C stops everything.\n`);

  let stopping = false;
  const stop = (why: string, code = 0) => {
    if (stopping) return; stopping = true;
    console.log(`\nStopping (${why})...`);
    clearInterval(tick);
    for (const c of Object.values(children)) if (c.pid && c.exitCode === null) killTree(c.pid);
    try { if (readLock()?.pid === process.pid) fs.unlinkSync(LOCK); } catch { /* already gone */ }
    setTimeout(() => process.exit(code), 500);
  };
  for (const [name, c] of Object.entries(children)) c.on("exit", (code) => { if (!stopping) stop(`${name} exited with code ${code}`, 1); });
  process.on("SIGINT", () => stop("Ctrl+C")); process.on("SIGTERM", () => stop("stop requested"));
  if (isWin) process.on("SIGBREAK", () => stop("stop requested"));

  const runTick = async () => {
    if (!env.CRON_SECRET) return;
    try {
      const res = await fetch(new URL("/api/cron/offline-check", `http://localhost:${port}`), { headers: { authorization: `Bearer ${env.CRON_SECRET}` }, signal: AbortSignal.timeout(60_000) });
      const body = (await res.json().catch(() => null)) as { data?: { opened?: number; pushRetries?: unknown } } | null;
      console.log(`[tick] offline check: HTTP ${res.status}${body?.data ? `, offline alerts opened ${body.data.opened ?? 0}` : ""}`);
    } catch { console.log("[tick] offline check: web application not reachable yet"); }
  };
  const tick = setInterval(runTick, TICK_MS);
  setTimeout(runTick, 60_000);
}

async function status() {
  const lock = readLock();
  if (lock && alive(lock.pid)) console.log(`dev:all running: pid ${lock.pid} since ${lock.started}; web pid ${lock.children.web}, worker pid ${lock.children.worker}`);
  else console.log("dev:all is not running");
  console.log("\nPreflight:");
  await preflight(false);
  if (mode === "database") {
    console.log("\nHousehold databases (npm run tenancy -- status):");
    spawnSync("npm run --silent tenancy -- status", { shell: true, stdio: "inherit", env: process.env });
    if (env.MAINTENANCE_DATABASE_URL) {
      const sql = postgres(env.MAINTENANCE_DATABASE_URL, { max: 1, connect_timeout: 5, onnotice: () => {} });
      try {
        const rows = await sql.begin(async (tx) => {
          await tx.unsafe("set local role jk_maintenance");
          return tx`select count(*)::int households, max(last_rollup_at) last_rollup, max(last_sync_at) last_sync,
            count(*) filter (where consecutive_failures > 0)::int failing from public.tenant_maintenance`;
        });
        const r = rows[0]!;
        console.log(`\nMaintenance: ${r.households} household(s) processed; last rollup ${r.last_rollup?.toISOString?.() ?? "never"}; last platform sync ${r.last_sync?.toISOString?.() ?? "never"}; failing ${r.failing}`);
      } catch (e) { console.log(`\nMaintenance: not readable (${(e as { code?: string }).code ?? "error"}) as ${who(env.MAINTENANCE_DATABASE_URL)}`); }
      finally { await sql.end({ timeout: 2 }); }
    }
  }
}

function stopRunning() {
  const lock = readLock();
  if (!lock || !alive(lock.pid)) { console.log("dev:all is not running"); try { fs.unlinkSync(LOCK); } catch { /* none */ } return; }
  for (const pid of Object.values(lock.children)) if (pid && alive(pid)) killTree(pid);
  killTree(lock.pid);
  try { fs.unlinkSync(LOCK); } catch { /* already gone */ }
  console.log(`stopped dev:all (pid ${lock.pid}) and its web and worker processes`);
}

const run = cmd === "status" ? status : cmd === "stop" ? async () => stopRunning() : start;
run().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
