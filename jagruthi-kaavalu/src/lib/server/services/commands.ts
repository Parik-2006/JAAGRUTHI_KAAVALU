import "server-only";
import type { Tx } from "../db";
import { asService, asUser } from "../db";
import { AppError } from "../errors";
import { assertTenancyModeConsistent, databaseTenancy } from "../tenancy/household";
import { tenantUserTx } from "../tenancy/router";
import { ensureDeviceAttached } from "../tenancy/reconcile";

export type CommandRow = {
  id: string; device_id: string; household_id: string | null; status: string; is_simulation: boolean;
  nonce: string; expires_at: Date; attempt_count: number; requested_at: Date;
};

export async function requestShutoff(userId: string, deviceId: string, idempotencyKey: string, alertId: string | null, householdId?: string) {
  if (databaseTenancy()) {
    // Phase 4.5: authorisation in the control plane (the caller is a member of the household the device is
    // CURRENTLY assigned to, at generation G), then the command is created in that household's database
    // with G; the household database refuses it if its device history is for another assignment.
    await assertTenancyModeConsistent();
    const [d] = await asService((tx) => tx`select household_id::text, state::text, assignment_generation::int as g from public.devices where id = ${deviceId}`);
    if (!d || !d.household_id || d.state !== "active" || (householdId && d.household_id !== householdId)) throw new AppError("FORBIDDEN", 403);
    const hid = d.household_id as string;
    await ensureDeviceAttached(hid, deviceId);
    return tenantUserTx(userId, hid, async (tx) => {
      const [row] = await tx`select (c).* from (select public.request_shutoff(${deviceId}, ${idempotencyKey}, ${alertId}, ${d.g}::bigint) as c) s`;
      return row as CommandRow;
    });
  }
  return asUser(userId, async (tx) => {
    const [row] = await tx`select (c).* from (select public.request_shutoff(${deviceId}, ${idempotencyKey}, ${alertId}) as c) s`;
    return row as CommandRow;
  });
}

/** Expires commands past their deadline. DELIVERED commands that time out become
 *  UNCONFIRMED: the device may have acted but never told us. */
export async function expireCommands(tx: Tx, deviceId: string) {
  await tx`update public.device_commands set status = 'UNCONFIRMED', failure_reason = 'no_acknowledgement'
    where device_id = ${deviceId} and status = 'DELIVERED' and expires_at <= now()`;
  await tx`update public.device_commands set status = 'EXPIRED', finished_at = now(), failure_reason = 'expired'
    where device_id = ${deviceId} and status in ('REQUESTED', 'AUTHORIZED', 'QUEUED') and expires_at <= now()`;
}

/** Device poll. Marks queued commands delivered and returns them with their nonce, which
 *  the device must echo back. Re-delivers a DELIVERED command after 10 s, max 5 attempts. */
export async function fetchCommands(tx: Tx, deviceId: string, isSimulation: boolean) {
  await expireCommands(tx, deviceId);
  return tx<CommandRow[]>`
    update public.device_commands set
      status = 'DELIVERED', delivered_at = coalesce(delivered_at, now()), attempt_count = attempt_count + 1
    where device_id = ${deviceId} and is_simulation = ${isSimulation} and attempt_count < 5
      and (status = 'QUEUED' or (status = 'DELIVERED' and delivered_at < now() - interval '10 seconds'))
    returning id, device_id, household_id, status, is_simulation, nonce, expires_at, attempt_count, requested_at`;
}

export type AckInput = { commandId: string; nonce: string; result: "executed" | "failed"; relayState: boolean | null; valveMode: "simulated" | "physical"; reason?: string };

export async function acknowledgeCommand(tx: Tx, deviceId: string, isSimulation: boolean, a: AckInput) {
  const [cmd] = await tx<CommandRow[]>`select * from public.device_commands where id = ${a.commandId} for update`;
  const reject = async (why: string) => {
    if (cmd) await tx`insert into public.command_acknowledgements (command_id, reported_status, relay_state, valve_mode, accepted, reject_reason)
      values (${cmd.id}, ${a.result}, ${a.relayState}, ${a.valveMode}, false, ${why})`;
    return { accepted: false as const, reason: why };
  };
  if (!cmd || cmd.device_id !== deviceId) return reject("unknown_command");
  if (cmd.is_simulation !== isSimulation) return reject("simulation_mismatch");
  if (cmd.nonce !== a.nonce) return reject("nonce_mismatch");
  if (!["DELIVERED", "UNCONFIRMED"].includes(cmd.status)) return reject(`invalid_state_${cmd.status}`);
  // A physical device whose valve hardware is not validated may only report simulated relay operation.
  if (!isSimulation && a.valveMode === "physical") {
    const [d] = await tx`select valve_hardware_validated from public.devices where id = ${deviceId}`;
    if (!d?.valve_hardware_validated) return reject("valve_not_validated");
  }
  if (a.result === "failed") {
    await tx`update public.device_commands set status = 'FAILED', failure_reason = ${a.reason ?? "device_reported_failure"}, finished_at = now() where id = ${cmd.id}`;
  } else {
    await tx`update public.device_commands set status = 'EXECUTED', executed_at = now() where id = ${cmd.id}`;
    await tx`update public.device_commands set status = 'ACKNOWLEDGED', acknowledged_at = now(), finished_at = now() where id = ${cmd.id}`;
    await tx`update public.device_status set valve_reported = 'closed', relay_state = ${a.relayState}, valve_mode = ${a.valveMode}, updated_at = now()
      where device_id = ${deviceId}`;
  }
  await tx`insert into public.command_acknowledgements (command_id, reported_status, relay_state, valve_mode, accepted)
    values (${cmd.id}, ${a.result}, ${a.relayState}, ${a.valveMode}, true)`;
  await tx`insert into public.audit_logs (actor_id, actor_type, household_id, action, target_type, target_id, details)
    values (${deviceId}, 'device', ${cmd.household_id}, 'command.ack', 'command', ${cmd.id},
            ${tx.json({ result: a.result, valve_mode: a.valveMode, simulation: isSimulation })})`;
  return { accepted: true as const };
}
