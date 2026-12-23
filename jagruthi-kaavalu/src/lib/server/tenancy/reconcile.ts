import "server-only";
/* Phase 4.5: reconciles a household database's device history with the control plane's registry.
 *
 * The registry change (pair, unpair, rename, practice device) commits in the control plane first and
 * queues an outbox job (device_attach / device_release) that the maintenance worker applies. To avoid a
 * visible delay, the web request that made the change also reconciles immediately, best effort: if the
 * household database is unavailable the job remains and applies later (idempotent, generation-ordered,
 * so the two paths can run in any order without a stale write winning). */
import { asService } from "../db";
import { householdServiceTx } from "./household";
import { ensureAttached } from "./devices";

type Reg = { id: string; serial: string; kind: "physical" | "virtual"; name: string; firmware_version: string | null; valve_hardware_validated: boolean;
  paired_at: Date | null; household_id: string | null; state: string; assignment_generation: number };

async function registry(hid: string) {
  return asService((tx) => tx<Reg[]>`select id::text, serial, kind::text as kind, name, firmware_version, valve_hardware_validated, paired_at,
      household_id::text, state::text, assignment_generation::int from public.devices where household_id = ${hid} and state = 'active'`);
}

/** Brings one household database's device history in line with the registry. Returns what changed. */
export async function reconcileHouseholdDevices(hid: string) {
  const current = await registry(hid);
  return householdServiceTx(hid, async (tx) => {
    let attached = 0, released = 0, updated = 0;
    for (const f of current) {
      const before = await tx`select assignment_generation::int as g from public.devices where id = ${f.id}`;
      await ensureAttached(tx, f.id, f);
      if (!before.length || (before[0]!.g as number) < f.assignment_generation) attached++;
      // same assignment: keep the display facts current (rename, firmware, valve validation)
      const u = await tx`update public.devices set name = ${f.name}, firmware_version = coalesce(${f.firmware_version}, firmware_version),
          valve_hardware_validated = ${f.valve_hardware_validated}
        where id = ${f.id} and assignment_generation = ${f.assignment_generation}
          and (name, valve_hardware_validated) is distinct from (${f.name}, ${f.valve_hardware_validated})`;
      updated += u.count;
    }
    const stale = await tx`select id::text from public.devices where state = 'active' and not (id = any(${current.map((c) => c.id)}::uuid[]))`;
    for (const s of stale) {
      const [r] = await asService((t) => t`select assignment_generation::int as g from public.devices where id = ${s.id as string}`);
      if (!r) continue;
      // The web runtime cannot read the job queue (least privilege), so it releases without the
      // registry's release instant; the queued device_release job (maintenance worker) carries that
      // instant and moves readings that raced the release into quarantine (idempotent).
      await tx`select jk_tenant.release_device(${s.id as string}::uuid, ${r.g as number}::bigint, 'device_unpaired', null)`;
      released++;
    }
    return { attached, released, updated };
  });
}

/** Ensures one device is attached in the household database before a command is created there. */
export async function ensureDeviceAttached(hid: string, deviceId: string) {
  const current = (await registry(hid)).find((d) => d.id === deviceId);
  if (!current) return;
  await householdServiceTx(hid, (tx) => ensureAttached(tx, deviceId, current));
}

/** Best effort after a registry change in a web request (the outbox job is the guarantee). */
export async function reconcileSoon(hid: string | null | undefined) {
  if (!hid) return;
  try { await reconcileHouseholdDevices(hid); } catch { /* the queued job applies it later */ }
}
