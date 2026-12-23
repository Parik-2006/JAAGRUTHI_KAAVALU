/* Legacy migration (Phase 4.5): moves EXISTING households of a shared-mode database into their own
 * household databases.   discover -> plan -> provision -> copy -> validate -> cutover (-> rollback)
 *
 * The database being converted is the control plane itself (migration 0014 is applied to it; it stays the
 * home of identities, memberships, the device registry and the platform projections). Household data is
 * COPIED, never moved: the shared rows stay where they are, so a rollback is a mode switch, not a restore.
 *
 * Safety
 *  - LEGACY_SOURCE_URL (an administrator of the database being converted, needed to read every household
 *    past RLS) and PROVISIONER_DATABASE_URL must name the SAME database; jk_dev and other protected
 *    databases are refused by the CLI (assertSafeAdminTarget). Running this on jk_dev requires separate
 *    owner approval and the adoption procedure in docs/setup/PHASE4_5_DEV_DATABASE_UPGRADE.md.
 *  - The tenancy mode is GLOBAL. Cutover happens once, for all households, after every household has been
 *    copied and validated; it is refused otherwise. Per-household cutover is not supported (deliberately:
 *    there is no per-household routing flag, so a partially migrated platform would serve some households
 *    from stale shared rows).
 *  - Copy runs in a maintenance window (web application and device ingestion stopped). Shared-mode writes
 *    made after copy are detected by validate/cutover (fingerprint mismatch) and the cutover refuses.
 *  - Rollback switches back to shared mode. Writes made in household databases AFTER the cutover are NOT
 *    copied back to the shared tables; the household databases are kept (never dropped) so they can be
 *    inspected or re-cut over.
 *  - Each household's copy is a single transaction in its household database: a failure leaves it empty,
 *    and a household that already holds copied data is not copied twice (idempotent re-run). */
import postgres from "postgres";
import { ident } from "./naming";
import { applyServiceModePrivileges } from "./ownership";
import { TenantError, connectAs, loadRegistry, provisionTenant, type ProvisionCtx } from "./provision";

export type LegacyStep = "discover" | "plan" | "provision" | "copy" | "validate" | "cutover" | "rollback";
export type LegacyOpts = { source: string; prov: ProvisionCtx; household?: string; confirm?: string; log?: (s: string) => void };

type Spec = { table: string; filter: string; order: string; skipCols?: string[] };
/** Household-scoped shared tables, in foreign-key order. $1 = household id. */
const SPECS: Spec[] = [
  { table: "device_status", filter: "household_id = $1", order: "device_id" },
  { table: "simulation_sessions", filter: "household_id = $1", order: "id" },
  { table: "simulation_readings", filter: "session_id in (select id from public.simulation_sessions where household_id = $1)", order: "id" },
  { table: "simulation_events", filter: "session_id in (select id from public.simulation_sessions where household_id = $1)", order: "id" },
  { table: "sensor_readings", filter: "household_id = $1", order: "id" },
  { table: "alert_events", filter: "household_id = $1", order: "id" },
  { table: "alert_acknowledgements", filter: "alert_id in (select id from public.alert_events where household_id = $1)", order: "alert_id, user_id" },
  { table: "incident_responses", filter: "household_id = $1", order: "id" },   // Phase 5
  { table: "device_commands", filter: "household_id = $1", order: "id" },
  { table: "command_acknowledgements", filter: "command_id in (select id from public.device_commands where household_id = $1)", order: "id" },
  { table: "notification_logs", filter: "household_id = $1", order: "id" },
  { table: "audit_logs", filter: "household_id = $1", order: "id" },
  // computed_at differs after the household database recomputes the (identical) summary
  { table: "sensor_hourly", filter: "household_id = $1", order: "device_id, hour_start", skipCols: ["computed_at"] },
];
const DEVICE_SOURCES = ["devices", "device_status", "sensor_readings", "alert_events", "device_commands", "simulation_sessions", "sensor_hourly"];
const WITH_GENERATION = new Set(["sensor_readings", "device_commands"]);
const BATCH = 1000;

async function columns(sql: postgres.Sql | postgres.TransactionSql, table: string) {
  return (await sql`select column_name c from information_schema.columns where table_schema = 'public' and table_name = ${table} order by ordinal_position`).map((r) => r.c as string);
}

function sourceDb(source: string) { return decodeURIComponent(new URL(source).pathname.slice(1)); }

async function households(src: postgres.Sql, only?: string) {
  const rows = await src`select id::text, archived_at is not null archived, is_demonstration demo from public.households
    where ${only ?? null}::uuid is null or id = ${only ?? null}::uuid order by created_at, id`;
  if (only && !rows.length) throw new TenantError("HOUSEHOLD_NOT_FOUND");
  return rows as unknown as { id: string; archived: boolean; demo: boolean }[];
}

async function counts(src: postgres.Sql, hid: string) {
  const out: Record<string, number> = {};
  out.devices = Number((await src.unsafe(`select count(*) n from public.devices where household_id = $1`, [hid]))[0]!.n);
  for (const s of SPECS) out[s.table] = Number((await src.unsafe(`select count(*) n from public.${ident(s.table)} where ${s.filter}`, [hid]))[0]!.n);
  return out;
}

/** Devices whose history belongs to the household: the current ones and any it used before. */
async function deviceSet(src: postgres.Sql, hid: string) {
  const union = DEVICE_SOURCES.map((t) => `select ${t === "devices" ? "id" : "device_id"} as id from public.${ident(t)} where household_id = $1`).join(" union ");
  return src.unsafe(`select d.id, d.kind, d.state, d.assignment_generation, (d.household_id = $1) as current, row_to_json(d)::text as j
    from public.devices d where d.id in (${union}) order by d.id`, [hid]);
}

async function asOwner<T>(c: postgres.Sql, owner: string, fn: (tx: postgres.TransactionSql) => Promise<T>) {
  return c.begin(async (tx) => { await tx.unsafe(`set local role ${ident(owner)}`); return fn(tx); }) as Promise<T>;
}

async function openTenant(prov: ProvisionCtx, hid: string) {
  const { names, reg } = await loadRegistry(prov, hid);
  if (!["ready", "archived", "upgrade_required"].includes(reg.status)) throw new TenantError("TENANT_NOT_READY");
  return { names, c: connectAs(prov, names.database, prov.provisionerLogin, prov.provisionerPassword) };
}

async function copyHousehold(src: postgres.Sql, prov: ProvisionCtx, hid: string, log: (s: string) => void) {
  const { names, c } = await openTenant(prov, hid);
  try {
    return await asOwner(c, names.owner, async (tx) => {
      const [{ n } = { n: 0 }] = await tx`select (select count(*) from public.devices) + (select count(*) from public.audit_logs) + (select count(*) from public.sensor_hourly) n`;
      if (Number(n) > 0) { log(`${hid}: household database already holds data; not copied again`); return { copied: false, rows: {} as Record<string, number> }; }
      const rows: Record<string, number> = {};
      // devices: current ones as in the registry; earlier ones as released history of this household
      const devs = await deviceSet(src, hid);
      const gen: Record<string, string> = {};
      const tcols = await columns(tx, "devices");
      const docs = devs.map((d) => {
        gen[d.id as string] = String(d.assignment_generation ?? 0);
        const state = d.current ? d.state : d.kind === "virtual" ? "revoked" : "unpaired";
        return { ...(JSON.parse(d.j as string) as Record<string, unknown>), household_id: hid, state };
      });
      if (docs.length) {
        await tx.unsafe(`insert into public.devices (${tcols.map(ident).join(", ")})
          select ${tcols.map(ident).join(", ")} from json_populate_recordset(null::public.devices, $1::text::json)`, [JSON.stringify(docs)]);
      }
      rows.devices = devs.length;
      for (const s of SPECS) {
        const tc = new Set(await columns(tx, s.table));
        const cols = (await columns(src, s.table)).filter((x) => tc.has(x));
        const withGen = WITH_GENERATION.has(s.table) && tc.has("assignment_generation");
        const sel = cols.map(ident).join(", ") + (withGen ? `, ($2::text::jsonb ->> device_id::text)::bigint as assignment_generation` : "");
        const insertCols = (withGen ? [...cols, "assignment_generation"] : cols).map(ident).join(", ");
        let total = 0;
        const cursor = src.unsafe(`select row_to_json(r)::text as j from (select ${sel} from public.${ident(s.table)} where ${s.filter} order by ${s.order}) r`,
          withGen ? [hid, JSON.stringify(gen)] : [hid]).cursor(BATCH);
        for await (const batch of cursor) {
          await tx.unsafe(`insert into public.${ident(s.table)} (${insertCols})
            select ${insertCols} from json_populate_recordset(null::public.${ident(s.table)}, $1::text::json)`, [`[${batch.map((r) => r.j as string).join(",")}]`]);
          total += batch.length;
        }
        rows[s.table] = total;
        if (tc.has("id") && total > 0) {
          const [seq] = await tx`select pg_get_serial_sequence(${"public." + s.table}, 'id') s`;
          if (seq?.s) await tx.unsafe(`select setval($1, (select max(id) from public.${ident(s.table)}))`, [seq.s]);
        }
      }
      // earlier devices: released, as the router would have left them
      await tx`update public.devices set household_id = null where state <> 'active' and id = any(${devs.filter((d) => !d.current).map((d) => d.id as string)}::uuid[])`;
      await tx`update public.device_status set household_id = null where device_id in (select id from public.devices where household_id is null)`;
      log(`${hid}: copied ${Object.values(rows).reduce((a, b) => a + b, 0)} rows into ${names.database}`);
      return { copied: true, rows };
    });
  } finally { await c.end({ timeout: 2 }); }
}

const fingerprint = (cols: string[], from: string) =>
  `select count(*)::bigint n, md5(coalesce(string_agg(r::text, '|' order by r::text), '')) f from (select ${cols.map(ident).join(", ")} from ${from}) r`;

async function validateHousehold(src: postgres.Sql, prov: ProvisionCtx, hid: string) {
  const { names, c } = await openTenant(prov, hid);
  try {
    return await asOwner(c, names.owner, async (tx) => {
      // row text must not depend on per-connection settings (timestamptz is printed in the session time zone)
      await tx.unsafe("set local timezone = 'UTC'; set local extra_float_digits = 3");
      const tables: { table: string; source: number; target: number; match: boolean }[] = [];
      const [ds] = await src.unsafe(`select count(*) n, md5(coalesce(string_agg(id::text || serial || kind::text, '|' order by id), '')) f from public.devices d where d.id in (${DEVICE_SOURCES.map((t) => `select ${t === "devices" ? "id" : "device_id"} from public.${ident(t)} where household_id = $1`).join(" union ")})`, [hid]);
      const [dt] = await tx.unsafe(`select count(*) n, md5(coalesce(string_agg(id::text || serial || kind::text, '|' order by id), '')) f from public.devices`);
      tables.push({ table: "devices", source: Number(ds!.n), target: Number(dt!.n), match: ds!.f === dt!.f });
      for (const s of SPECS) {
        const tc = new Set(await columns(tx, s.table));
        const cols = (await columns(src, s.table)).filter((x) => tc.has(x) && !(s.skipCols ?? []).includes(x)
          && !(s.table === "device_status" && x === "household_id"));
        const [a] = await src.begin(async (q) => { await q.unsafe("set local timezone = 'UTC'; set local extra_float_digits = 3"); return q.unsafe(fingerprint(cols, `public.${ident(s.table)} where ${s.filter}`), [hid]); });
        const [b] = await tx.unsafe(fingerprint(cols, `public.${ident(s.table)}`));
        tables.push({ table: s.table, source: Number(a!.n), target: Number(b!.n), match: a!.n === b!.n && a!.f === b!.f });
      }
      return { household: hid, database: names.database, ok: tables.every((t) => t.match), tables };
    });
  } finally { await c.end({ timeout: 2 }); }
}

export async function legacyMigrate(step: LegacyStep, o: LegacyOpts) {
  const log = o.log ?? (() => {});
  const provDb = decodeURIComponent(new URL(tenantUrlOf(o.prov)).pathname.slice(1));
  if (sourceDb(o.source) !== provDb) throw new TenantError("LEGACY_SOURCE_NOT_CONTROL_PLANE");
  const src = postgres(o.source, { max: 2, onnotice: () => {} });
  try {
    const [settings] = await src`select mode, name_prefix from public.tenancy_settings`;
    if (!settings) throw new TenantError("TENANCY_NOT_INSTALLED");
    const list = await households(src, o.household);
    switch (step) {
      case "discover": {
        const out = [];
        for (const h of list) out.push({ household: h.id, archived: h.archived, demonstration: h.demo, rows: await counts(src, h.id) });
        const lab = await src`select count(*)::int n from public.devices where household_id is null`;
        return { database: sourceDb(o.source), mode: settings.mode, households: out, devicesWithoutHousehold: lab[0]!.n,
                 note: "Devices without a household, identities, memberships and lab sessions stay in the control plane." };
      }
      case "plan": {
        const reg = new Map((await src`select household_id::text h, database_name, status from public.tenant_databases`).map((r) => [r.h as string, r]));
        const items = [];
        for (const h of list) {
          const [nm] = await src`select public.tenant_database_name(${h.id}::uuid, ${settings.name_prefix}) n`;
          const c = await counts(src, h.id);
          items.push({ household: h.id, target: nm!.n, registry: reg.get(h.id)?.status ?? "unregistered", rows: Object.values(c).reduce((a, b) => a + b, 0) });
        }
        return { mode: settings.mode, prefix: settings.name_prefix, households: items.length, items,
                 preconditions: ["tenancy mode is 'shared' until cutover", "web application and device ingestion stopped (maintenance window)",
                   "a fresh pg_dump of the whole database was taken", "provisioner, maintenance and encryption keys configured"],
                 blockers: settings.mode !== "shared" ? ["tenancy mode is already 'database'"] : [] };
      }
      case "provision": {
        if (settings.mode !== "shared") throw new TenantError("LEGACY_ALREADY_CUT_OVER");
        const out = [];
        for (const h of list) {
          // register exactly as the households_tenant_register trigger does for new households
          await src`insert into public.tenant_databases (household_id, database_name, owner_role, runtime_login, maintenance_login, is_test)
            select ${h.id}::uuid, n, n || '_o', n, n || '_m', ${settings.name_prefix === "jk_tt"} from public.tenant_database_name(${h.id}::uuid, ${settings.name_prefix}) n
            on conflict (household_id) do nothing`;
          const r = await provisionTenant(o.prov, h.id);
          if (h.archived) await src`update public.tenant_databases set status = 'archived', archived_at = (select archived_at from public.households where id = ${h.id}::uuid), updated_at = now()
            where household_id = ${h.id}::uuid and status = 'ready'`;
          out.push({ household: h.id, database: r.database, created: r.createdDatabase });
          log(`${h.id}: ${r.database} ready`);
        }
        return { provisioned: out };
      }
      case "copy": {
        if (settings.mode !== "shared") throw new TenantError("LEGACY_ALREADY_CUT_OVER");
        const out = [];
        for (const h of list) out.push({ household: h.id, ...(await copyHousehold(src, o.prov, h.id, log)) });
        return { copied: out };
      }
      case "validate": {
        const out = [];
        for (const h of list) out.push(await validateHousehold(src, o.prov, h.id));
        return { ok: out.every((x) => x.ok), households: out };
      }
      case "cutover": {
        if (o.household) throw new TenantError("LEGACY_CUTOVER_IS_GLOBAL");
        if (o.confirm !== sourceDb(o.source)) throw new TenantError("CUTOVER_CONFIRMATION_REQUIRED");
        if (settings.mode !== "shared") throw new TenantError("LEGACY_ALREADY_CUT_OVER");
        const checks = [];
        for (const h of list) checks.push(await validateHousehold(src, o.prov, h.id));
        const bad = checks.filter((x) => !x.ok).map((x) => x.household);
        if (bad.length) return { cutover: false, reason: "validation failed", households: bad };
        await src.begin(async (tx) => {
          await tx`update public.tenancy_settings set mode = 'database'`;
          await applyServiceModePrivileges(tx, "database");
          await tx`insert into public.audit_logs (actor_type, action, target_type, details) values ('system', 'tenancy.cutover', 'tenancy', ${tx.json({ households: list.length })})`;
        });
        return { cutover: true, households: list.length, next: "restart every web and worker process with TENANCY_MODE=database (until then they answer 503 TENANCY_MODE_MISMATCH)" };
      }
      case "rollback": {
        if (o.confirm !== sourceDb(o.source)) throw new TenantError("ROLLBACK_CONFIRMATION_REQUIRED");
        await src.begin(async (tx) => {
          await tx`update public.tenancy_settings set mode = 'shared'`;
          await applyServiceModePrivileges(tx, "shared");
          await tx`insert into public.audit_logs (actor_type, action, target_type, details) values ('system', 'tenancy.rollback', 'tenancy', ${tx.json({ households: list.length })})`;
        });
        return { rolledBack: true, warning: "Writes made in household databases after the cutover are NOT in the shared tables. Household databases are kept.",
                 next: "restart every web and worker process with TENANCY_MODE=shared" };
      }
      default: throw new TenantError("UNKNOWN_STEP");
    }
  } finally { await src.end({ timeout: 2 }); }
}

function tenantUrlOf(p: ProvisionCtx) {
  // the provisioner's control-plane database, from its connection options (no credentials involved)
  const opts = (p.control as unknown as { options: { database: string; host: string[]; port: number[] } }).options;
  return `postgres://x@${opts.host[0]}:${opts.port[0]}/${encodeURIComponent(opts.database)}`;
}
