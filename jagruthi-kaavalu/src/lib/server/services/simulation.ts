import "server-only";
import { randomUUID } from "node:crypto";
import { asService, asUser, type Tx } from "../db";
import { AppError } from "../errors";
import { PRACTICE_SCENARIOS, scenarioByKey, type Frame, type Scenario } from "@/simulation/scenarios";
import { advance, initialSimState, SAMPLE_INTERVAL_MS, type LocalReading, type SimState } from "@/lib/domain/simulation";
import { rngFor } from "@/lib/domain/rng";
import { openAlert, resolveAlert, type AlertType } from "./alerts";
import { notifyAlert } from "./notifications";
import { acknowledgeCommand, fetchCommands, requestShutoff } from "./commands";
import type { CurrentUser } from "../auth";
import { databaseTenancy, householdServiceTx, householdTx } from "../tenancy/household";
import { ensureDeviceAttached } from "../tenancy/reconcile";

/** Phase 4.5: a household's practice sessions, readings, alerts and commands are household data (its own
 *  database in database mode); engineering-lab sessions on a virtual device with no household stay in the
 *  control plane. In shared mode both are asService on the shared database, exactly as before. */
const simTx = <T>(householdId: string | null, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  householdId && databaseTenancy() ? householdServiceTx(householdId, fn) : asService(fn);

export const MAX_STEPS_PER_TICK = 20;

export type ReplayRow = { mq6: number | null; mq2: number | null; temperature: number | null; humidity: number | null; ir: boolean };
export type CustomInput = Partial<{ mq6: number; mq2: number; temperature: number; humidity: number; ir: boolean }>;

type Persisted = {
  sim: SimState;
  pendingAck: null | { id: string; nonce: string; wait: number; executed: boolean };
  offlineSteps: number;
  custom: CustomInput | null;
  replay?: ReplayRow[];
  replaySource?: string;
};

type SessionRow = {
  id: string; household_id: string | null; device_id: string; mode: "synthetic" | "replay" | "practice";
  scenario: string; seed: number; speed: string; status: string; step: number; state: Persisted; created_by: string;
};

/** Who may run a simulation on a device: members on their household's virtual device,
 *  system admins only on lab virtual devices that belong to no household. */
async function assertSimAccess(user: CurrentUser, deviceId: string) {
  const [d] = await asService((tx) => tx`select id, kind, household_id, state from public.devices where id = ${deviceId}`);
  if (!d || d.kind !== "virtual" || d.state !== "active") throw new AppError("SIMULATION_ISOLATION", 403);
  if (d.household_id) {
    if (user.membership?.householdId !== d.household_id) throw new AppError("FORBIDDEN", 403);
  } else if (user.systemRole !== "system_admin") throw new AppError("FORBIDDEN", 403);
  return d as { id: string; household_id: string | null };
}

export async function getOrCreateLabDevice(user: CurrentUser) {
  if (user.systemRole !== "system_admin") throw new AppError("FORBIDDEN", 403);
  return asService(async (tx) => {
    const [d] = await tx`select id from public.devices where kind = 'virtual' and household_id is null and state = 'active' order by created_at limit 1`;
    if (d) return d.id as string;
    const [n] = await tx`insert into public.devices (serial, kind, state, name, firmware_version)
      values (${"JK-LAB" + randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}, 'virtual', 'active', 'Engineering lab virtual ESP32', 'virtual-1.0')
      returning id`;
    await tx`insert into public.device_status (device_id, mq6_baseline, mq2_baseline, mq6_threshold, mq2_threshold,
      mq6_valid, mq2_valid, dht22_valid, valve_reported, valve_mode, sample_interval_ms)
      values (${n!.id}, 239, 775, 339, 1007, true, true, true, 'open', 'simulated', 2500)`;
    return n!.id as string;
  });
}

export async function startSimulation(user: CurrentUser, input: {
  deviceId: string; scenario: string; seed?: number; speed?: number; mode: "synthetic" | "replay" | "practice";
  replay?: ReplayRow[]; replaySource?: string;
}) {
  const dev = await assertSimAccess(user, input.deviceId);
  const isLab = !dev.household_id;
  if (!isLab && user.systemRole !== "system_admin" && input.mode !== "practice") throw new AppError("FORBIDDEN", 403);
  if (input.mode === "practice" && !PRACTICE_SCENARIOS.includes(input.scenario)) throw new AppError("FORBIDDEN", 403);
  if (input.mode === "replay") {
    if (!input.replay?.length) throw new AppError("REPLAY_EMPTY", 422);
  } else if (!scenarioByKey(input.scenario)) throw new AppError("UNKNOWN_SCENARIO", 422);
  const sc = scenarioByKey(input.scenario);
  const state: Persisted = {
    sim: initialSimState(sc?.behaviour?.warmupSteps ?? 0), pendingAck: null, offlineSteps: 0, custom: null,
    replay: input.mode === "replay" ? input.replay!.slice(0, 5000) : undefined, replaySource: input.replaySource,
  };
  if (dev.household_id && databaseTenancy()) await ensureDeviceAttached(dev.household_id, input.deviceId);
  return simTx(dev.household_id, async (tx) => {
    await resetVirtualDevice(tx, input.deviceId);
    await tx`update public.simulation_sessions set status = 'stopped', ended_at = now()
      where device_id = ${input.deviceId} and status in ('running', 'paused')`;
    const [row] = await tx`insert into public.simulation_sessions (household_id, device_id, mode, scenario, seed, speed, state, created_by)
      values (${dev.household_id}, ${input.deviceId}, ${input.mode}, ${input.mode === "replay" ? "replay" : input.scenario},
              ${input.seed ?? 42}, ${input.speed ?? 1}, ${tx.json(state as never)}, ${user.id})
      returning id`;
    await tx`insert into public.audit_logs (actor_id, actor_type, household_id, action, target_type, target_id, details)
      values (${user.id}, 'user', ${dev.household_id}, 'simulation.start', 'simulation', ${row!.id},
              ${tx.json({ scenario: input.scenario, mode: input.mode, seed: input.seed ?? 42 })})`;
    return row!.id as string;
  });
}

/** Stops simulations nobody has ticked for 5 minutes (tab closed) and clears their
 *  simulated alerts, so a forgotten practice run cannot leave a fake emergency on screen. */
export async function stopAbandonedSimulations(householdId: string | null) {
  await simTx(householdId, async (tx) => {
    const stale = await tx`update public.simulation_sessions set status = 'stopped', ended_at = now()
      where status in ('running', 'paused') and last_tick_at < now() - interval '5 minutes'
        and (${householdId}::uuid is null or household_id = ${householdId}::uuid)
      returning device_id`;
    for (const r of stale) await resetVirtualDevice(tx, r.device_id as string);
  });
}

/** Clears simulated state on a virtual device. Simulation-only: a physical valve is never reopened remotely. */
async function resetVirtualDevice(tx: Tx, deviceId: string) {
  await tx`update public.alert_events set status = 'resolved', resolved_at = now() where device_id = ${deviceId} and status = 'active' and is_simulation`;
  await tx`update public.device_commands set status = 'EXPIRED', finished_at = now(), failure_reason = 'simulation_reset'
    where device_id = ${deviceId} and is_simulation and status in ('REQUESTED', 'AUTHORIZED', 'QUEUED', 'DELIVERED')`;
  await tx`update public.device_commands set status = 'FAILED', finished_at = now(), failure_reason = 'simulation_reset'
    where device_id = ${deviceId} and is_simulation and status = 'UNCONFIRMED'`;
  await tx`update public.device_status set valve_reported = 'open', relay_state = null, local_warning = false, warming_up = false,
    mq6_valid = true, mq2_valid = true, dht22_valid = true, system_status = null, updated_at = now() where device_id = ${deviceId}`;
}

async function loadSession(user: CurrentUser, id: string) {
  const find = (tx: Tx) => tx<SessionRow[]>`select * from public.simulation_sessions where id = ${id}`;
  const hid = user.membership?.householdId ?? null;
  // a household database that is unavailable is an error (503), never a reason to look elsewhere; only a
  // session that does not exist there may be an engineering-lab session in the control plane
  let [s] = hid && databaseTenancy() ? await householdServiceTx(hid, find) : [];
  if (!s) [s] = await asService(find);   // lab sessions (control plane), or shared mode
  if (!s) throw new AppError("NOT_FOUND", 404);
  await assertSimAccess(user, s.device_id);
  return s;
}

export async function controlSimulation(user: CurrentUser, id: string, action: "pause" | "resume" | "stop" | "reset", speed?: number) {
  const s = await loadSession(user, id);
  await simTx(s.household_id, async (tx) => {
    if (action === "pause") await tx`update public.simulation_sessions set status = 'paused' where id = ${id} and status = 'running'`;
    if (action === "resume") await tx`update public.simulation_sessions set status = 'running' where id = ${id} and status = 'paused'`;
    if (action === "stop") {
      await tx`update public.simulation_sessions set status = 'stopped', ended_at = now() where id = ${id} and status in ('running', 'paused')`;
      await resetVirtualDevice(tx, s.device_id);
    }
    if (action === "reset") {
      const sc = scenarioByKey(s.scenario);
      const fresh: Persisted = { ...s.state, sim: initialSimState(sc?.behaviour?.warmupSteps ?? 0), pendingAck: null, offlineSteps: 0 };
      await tx`delete from public.simulation_readings where session_id = ${id}`;
      await tx`delete from public.simulation_events where session_id = ${id}`;
      await tx`update public.simulation_sessions set step = 0, status = 'running', ended_at = null, state = ${tx.json(fresh as never)} where id = ${id}`;
      await resetVirtualDevice(tx, s.device_id);
    }
    if (speed !== undefined) await tx`update public.simulation_sessions set speed = ${speed} where id = ${id}`;
  });
}

export async function setCustomInput(user: CurrentUser, id: string, custom: CustomInput | null) {
  if (user.systemRole !== "system_admin") throw new AppError("FORBIDDEN", 403);
  const s = await loadSession(user, id);
  await simTx(s.household_id, (tx) => tx`update public.simulation_sessions set state = ${tx.json({ ...s.state, custom } as never)} where id = ${id}`);
}

function frameFor(s: SessionRow, sc: Scenario | undefined, step: number): Frame | null {
  if (s.mode === "replay") {
    const r = s.state.replay?.[step];
    if (!r) return null;
    return { ...r, deviceOnline: true, networkUp: true, backendUp: true, powerOk: true };
  }
  if (!sc || step >= sc.steps) return null;
  const f = sc.frame(step, rngFor(s.seed, step));
  const c = s.state.custom;
  if (c) Object.assign(f, Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined)));
  return f;
}

/** Advances a session by up to MAX_STEPS_PER_TICK steps. Driven by the client while the
 *  simulation page is open, so it works on serverless hosting with no background workers. */
export async function tickSimulation(user: CurrentUser, id: string, requested: number) {
  const pending: { alertId: string; type: string; householdId: string; simulate?: "denied" | "failed" }[] = [];
  const actions: { kind: string; key?: string; alertId?: string | null }[] = [];
  const s0 = await loadSession(user, id);
  const result = await simTx(s0.household_id, async (tx) => {
    const [s] = await tx<SessionRow[]>`select * from public.simulation_sessions where id = ${id} for update`;
    if (!s || s.status !== "running") return { step: s?.step ?? 0, status: s?.status ?? "stopped" };
    const sc = scenarioByKey(s.scenario);
    const st = s.state;
    const dev = { deviceId: s.device_id, householdId: s.household_id, isSimulation: true };
    let step = s.step;
    let notifyMode: "denied" | "failed" | undefined;
    const n = Math.max(1, Math.min(MAX_STEPS_PER_TICK, requested));
    const baseTime = Date.now() - (n - 1) * SAMPLE_INTERVAL_MS;
    for (let i = 0; i < n; i++) {
      const frame = frameFor(s, sc, step);
      if (!frame) {
        await tx`update public.simulation_sessions set status = 'completed', ended_at = now() where id = ${id}`;
        await resetVirtualDevice(tx, s.device_id);   // a finished run must not leave a simulated alert active
        s.status = "completed";
        break;
      }
      const r = advance(st.sim, frame, step);
      st.sim = r.state;
      for (const e of r.events) await tx`insert into public.simulation_events (session_id, step, kind, message) values (${id}, ${step}, ${e.kind}, ${e.message})`;
      for (const a of frame.actions ?? []) {
        if (a === "notification_denied") notifyMode = "denied";
        else if (a === "notification_failed") notifyMode = "failed";
        else actions.push({ kind: a });
      }
      // uploaded readings reach the backend (possibly late, after an outage)
      for (const u of r.upload) await persistReading(tx, s, u, baseTime + i * SAMPLE_INTERVAL_MS, pending, dev, notifyMode);
      if (r.local) {
        const linkUp = frame.networkUp && frame.backendUp;
        if (linkUp) {
          st.offlineSteps = 0;
          await tx`update public.devices set last_seen_at = now() where id = ${s.device_id}`;
          await resolveAlert(tx, s.device_id, "DEVICE_OFFLINE");
          await processVirtualValve(tx, s, st, sc, true);
        } else {
          await processVirtualValve(tx, s, st, sc, false);
        }
        await tx`update public.device_status set local_warning = ${r.local.warning}, mq6_valid = ${r.local.mq6Valid},
          mq2_valid = ${r.local.mq2Valid}, dht22_valid = ${r.local.dhtValid}, valve_reported = ${st.sim.valve},
          system_status = ${linkUp ? "ONLINE" : "LINK_DOWN"}, updated_at = now() where device_id = ${s.device_id}`;
      } else {
        st.offlineSteps += 1;
        await tx`update public.device_status set system_status = 'OFFLINE', valve_reported = ${st.sim.valve}, updated_at = now()
          where device_id = ${s.device_id}`;
        if (st.offlineSteps === 4) {
          const aid = await openAlert(tx, dev, st.sim.valveClosedBy === "power_loss" ? "POWER_FAILURE" : "DEVICE_OFFLINE");
          if (aid && s.household_id) pending.push({ alertId: aid, type: "DEVICE_OFFLINE", householdId: s.household_id });
        }
      }
      step += 1;
    }
    await tx`update public.simulation_sessions set step = ${step}, state = ${tx.json(st as never)}, last_tick_at = now() where id = ${id}`;
    return { step, status: s.status };
  });

  // scripted user actions run as the session owner, through the same authorised paths as the UI
  for (const a of actions) await runScriptAction(s0, a.kind);
  for (const p of pending) {
    await notifyAlert({ householdId: p.householdId, alertId: p.alertId, type: p.type, isSimulation: true, onlyUserId: s0.created_by, simulate: p.simulate });
  }
  return result;
}

async function persistReading(tx: Tx, s: SessionRow, u: LocalReading, at: number,
  pending: { alertId: string; type: string; householdId: string; simulate?: "denied" | "failed" }[],
  dev: { deviceId: string; householdId: string | null; isSimulation: boolean }, simulate?: "denied" | "failed") {
  await tx`insert into public.simulation_readings (session_id, device_id, step, sampled_at, mq6_adc, mq2_adc,
      temperature_celsius, humidity_percent, ir_detected, mq6_valid, mq2_valid, dht22_valid, warning, data_source)
    values (${s.id}, ${s.device_id}, ${u.step}, ${new Date(at)}, ${u.mq6}, ${u.mq2}, ${u.temperature}, ${u.humidity}, ${u.ir},
      ${u.mq6Valid}, ${u.mq2Valid}, ${u.dhtValid}, ${u.warning}, ${s.mode === "replay" ? "REPLAY" : "SIMULATED"})
    on conflict (session_id, step) do nothing`;
  const push = (alertId: string | null, type: AlertType) => {
    if (alertId && s.household_id) pending.push({ alertId, type, householdId: s.household_id, simulate });
  };
  if (u.raisedNow) push(await openAlert(tx, dev, "POSSIBLE_LEAK", { scenario: s.scenario, step: u.step }), "POSSIBLE_LEAK");
  if (u.clearedNow) await resolveAlert(tx, s.device_id, "POSSIBLE_LEAK");
  if (u.fault) push(await openAlert(tx, dev, "SENSOR_FAULT", { step: u.step }), "SENSOR_FAULT");
  else await resolveAlert(tx, s.device_id, "SENSOR_FAULT");
  if (!u.dhtValid) await openAlert(tx, dev, "DHT_FAILURE"); else await resolveAlert(tx, s.device_id, "DHT_FAILURE");
}

/** Virtual relay/valve. Receives commands only while its link is up, executes after the
 *  scenario's delay, and acknowledges when it can reach the backend. */
async function processVirtualValve(tx: Tx, s: SessionRow, st: Persisted, sc: Scenario | undefined, linkUp: boolean) {
  if (linkUp && !st.pendingAck) {
    const [cmd] = await fetchCommands(tx, s.device_id, true);
    if (cmd) st.pendingAck = { id: cmd.id, nonce: cmd.nonce, wait: sc?.behaviour?.ackDelaySteps ?? 1, executed: false };
  }
  const p = st.pendingAck;
  if (!p) return;
  if (!p.executed) {
    p.wait -= 1;
    if (p.wait > 0) return;
    p.executed = true;
    if (!sc?.behaviour?.valveFails && st.sim.valve === "open") { st.sim.valve = "closed"; st.sim.valveClosedBy = "command"; }
  }
  if (!linkUp) return;
  const failed = !!sc?.behaviour?.valveFails;
  await acknowledgeCommand(tx, s.device_id, true, {
    commandId: p.id, nonce: p.nonce, result: failed ? "failed" : "executed", relayState: failed ? null : false,
    valveMode: "simulated", reason: failed ? "simulated_valve_failure" : undefined,
  });
  st.pendingAck = null;
}

async function runScriptAction(s: SessionRow, kind: string) {
  const [alert] = await simTx(s.household_id, (tx) => tx`select id from public.alert_events where device_id = ${s.device_id}
    and type = 'POSSIBLE_LEAK' and status = 'active' order by started_at desc limit 1`);
  const alertId = (alert?.id as string | undefined) ?? null;
  const owner = s.created_by;
  if (kind === "user_ack" && alertId) {
    await simTx(s.household_id, (tx) => tx`insert into public.alert_acknowledgements (alert_id, user_id) values (${alertId}, ${owner}) on conflict do nothing`);
  }
  if (!s.household_id && kind !== "user_ack" && kind !== "expire_command") {
    // lab devices have no household membership; insert directly with the same invariants
    await asService(async (tx) => {
      const ins = async (key: string) => tx`insert into public.device_commands (device_id, is_simulation, idempotency_key, requested_by, alert_id, expires_at, status)
        values (${s.device_id}, true, ${key}, ${owner}, ${alertId}, now() + interval '2 minutes', 'REQUESTED')
        on conflict do nothing returning id`;
      const [c] = await ins(`sim-${s.id}-${kind}`);
      if (kind === "duplicate_shutoff") await ins(`sim-${s.id}-${kind}`);
      if (kind === "multi_user_shutoff") await ins(`sim-${s.id}-${kind}-2`);
      if (c) {
        await tx`update public.device_commands set status = 'AUTHORIZED', authorized_at = now() where id = ${c.id}`;
        await tx`update public.device_commands set status = 'QUEUED', queued_at = now() where id = ${c.id}`;
      }
    });
    return;
  }
  if (kind === "user_shutoff") await requestShutoff(owner, s.device_id, `sim-${s.id}-${randomUUID()}`, alertId);
  if (kind === "duplicate_shutoff") {
    const key = `sim-${s.id}-dup`;
    await requestShutoff(owner, s.device_id, key, alertId);
    await requestShutoff(owner, s.device_id, key, alertId);
  }
  if (kind === "multi_user_shutoff") {
    await Promise.all([
      requestShutoff(owner, s.device_id, `sim-${s.id}-a`, alertId),
      requestShutoff(owner, s.device_id, `sim-${s.id}-b`, alertId),
      requestShutoff(owner, s.device_id, `sim-${s.id}-c`, alertId),
    ]);
  }
  if (kind === "expire_command") {
    await simTx(s.household_id, (tx) => tx`update public.device_commands set expires_at = now() - interval '1 second'
      where device_id = ${s.device_id} and status in ('QUEUED', 'AUTHORIZED', 'REQUESTED')`);
  }
}

export async function sessionSnapshot(user: CurrentUser, id: string, sinceStep = 0) {
  const s = await loadSession(user, id);
  // database mode: the member's own household database, membership re-checked by the router
  const read = <T>(fn: (tx: Tx) => Promise<T>) => s.household_id && databaseTenancy() && user.membership
    ? householdTx({ id: user.id, membership: user.membership }, fn) : asUser(user.id, fn);
  return read(async (tx) => {
    const readings = await tx`select step, sampled_at, mq6_adc, mq2_adc, temperature_celsius, humidity_percent, ir_detected,
      mq6_valid, mq2_valid, dht22_valid, warning, data_source from public.simulation_readings
      where session_id = ${id} and step >= ${sinceStep} order by step limit 500`;
    const events = await tx`select step, kind, message, created_at from public.simulation_events
      where session_id = ${id} and step >= ${sinceStep} order by id limit 500`;
    const sc = scenarioByKey(s.scenario);
    const total = s.mode === "replay" ? s.state.replay?.length ?? 0 : sc?.steps ?? 0;
    return {
      id: s.id, mode: s.mode, scenario: s.scenario, seed: s.seed, speed: Number(s.speed), status: s.status, step: s.step, total,
      valve: s.state.sim.valve, valveClosedBy: s.state.sim.valveClosedBy, countdown: s.state.sim.countdown,
      buffered: s.state.sim.buffered.length, online: s.state.sim.online, linkUp: s.state.sim.linkUp,
      baselines: { mq6: s.state.sim.detector.mq6.baseline, mq2: s.state.sim.detector.mq2.baseline },
      thresholds: { mq6: s.state.sim.detector.mq6.threshold, mq2: s.state.sim.detector.mq2.threshold },
      custom: s.state.custom, readings, events,
    };
  });
}
