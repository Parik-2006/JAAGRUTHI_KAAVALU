/* Phase 4.5 tenancy worker: one process (`npm run tenancy -- worker`) that
 *   1. provisions household databases from queued 'provision' jobs (and schema upgrades from 'migrate'
 *      jobs) as the dedicated provisioner login (CREATEDB/CREATEROLE, not a superuser);
 *   2. applies device outbox jobs (attach / release) as the maintenance login;
 *   3. runs the per-household maintenance pass (hourly rollups, platform synchronisation).
 * The web application never provisions: it only registers the household (control-plane trigger) and
 * shows the provisioning state. Every step is idempotent and resumable after a crash. */
import { claimJobs, completeJob, failJob } from "./jobs";
import { errorCode, migrateTenant, provisionTenant, type ProvisionCtx } from "./provision";
import { maintenancePass, runDeviceJobs, type MaintCtx } from "./maintenance";

export async function runProvisionJobs(ctx: ProvisionCtx, owner = `prov-${process.pid}`, limit = 3) {
  const jobs = await claimJobs(ctx.control, "jk_provisioning", ["provision", "migrate"], owner, limit, 600);
  const out: { id: string; kind: string; ok: boolean; code?: string }[] = [];
  for (const j of jobs) {
    try {
      if (!j.household_id) throw new Error("VALIDATION_FAILED");
      if (j.kind === "provision") await provisionTenant(ctx, j.household_id);
      else await migrateTenant(ctx, j.household_id);
      await completeJob(ctx.control, "jk_provisioning", j.id, owner);
      out.push({ id: j.id, kind: j.kind, ok: true });
    } catch (e) {
      const code = errorCode(e);
      // another worker holds this household's provisioning lock: try again shortly, not a failure
      await failJob(ctx.control, "jk_provisioning", j.id, owner, code);
      out.push({ id: j.id, kind: j.kind, ok: false, code });
      ctx.log?.(`job ${j.id} (${j.kind}) failed: ${code}`);
    }
  }
  return out;
}

export type WorkerOptions = { once?: boolean; intervalMs?: number; rollupEveryMs?: number; signal?: AbortSignal; log?: (s: string) => void };

/** The loop. `prov` may be omitted on a host that only runs maintenance. */
export async function runWorker(maint: MaintCtx, prov: ProvisionCtx | null, o: WorkerOptions = {}) {
  const log = o.log ?? (() => {});
  const interval = o.intervalMs ?? 5_000, rollupEvery = o.rollupEveryMs ?? 60_000;
  let lastPass = 0;
  for (;;) {
    const t0 = Date.now();
    try {
      if (prov) { const r = await runProvisionJobs(prov); if (r.length) log(`provisioning: ${JSON.stringify(r)}`); }
      const d = await runDeviceJobs(maint);
      if (d.claimed) log(`device jobs: ${JSON.stringify(d)}`);
      if (Date.now() - lastPass >= rollupEvery || o.once) {
        const p = await maintenancePass(maint);
        lastPass = Date.now();
        const failed = p.filter((x) => !x.ok);
        log(`maintenance pass: ${p.length} household(s), ${failed.length} failed${failed.length ? " " + JSON.stringify(failed.map((f) => [f.hid.slice(0, 8), f.code])) : ""}`);
      }
      await maint.pools.evictIdle();
    } catch (e) { log(`worker cycle error: ${errorCode(e)}`); }
    if (o.once || o.signal?.aborted) return;
    await new Promise((r) => setTimeout(r, Math.max(250, interval - (Date.now() - t0))));
    if (o.signal?.aborted) return;
  }
}
