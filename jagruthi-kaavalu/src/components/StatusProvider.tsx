"use client";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { usePoll } from "@/hooks/usePoll";
import type { HouseholdStatus } from "@/lib/server/queries";
import { classifyApiError, evaluateHousehold, type AppConnection, type Evaluation } from "@/lib/domain/household-status";

type Ctx = {
  status: HouseholdStatus | undefined;
  /** True when what is shown cannot be vouched for as current (Phase 1.1 meaning, kept). */
  stale: boolean;
  reload: () => Promise<void>;
  evaluation: Evaluation | null;
  connection: AppConnection;
  /** Last successful refresh by THIS phone (not the device's last contact). */
  lastOk: number | null;
  isDemonstration: boolean;
};
const StatusCtx = createContext<Ctx>({ status: undefined, stale: true, reload: async () => {}, evaluation: null, connection: "online", lastOk: null, isDemonstration: false });

/** One poller per tab for the household's live status, shared by Home, Alerts, the navigation marker and
 *  the emergency view. Combines the server's status with what this phone knows about its own
 *  connection (lib/domain/household-status.ts). */
export function StatusProvider({ initial, isDemonstration = false, children }: { initial?: HouseholdStatus; isDemonstration?: boolean; children: ReactNode }) {
  // The first render uses the server's own timestamp for both clocks, so server and browser HTML match.
  const renderedAt = initial ? Date.parse(initial.serverTime) : 0;
  const { data, lastOk, error, reload } = usePoll<HouseholdStatus>("/api/household/status", 4000, initial, renderedAt || undefined);
  const [online, setOnline] = useState(true);
  const [now, setNow] = useState(renderedAt);
  useEffect(() => {
    const set = () => setOnline(navigator.onLine);
    set();
    window.addEventListener("online", set); window.addEventListener("offline", set);
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 5000);
    return () => { window.removeEventListener("online", set); window.removeEventListener("offline", set); clearInterval(tick); };
  }, []);
  const connection: AppConnection = !online ? "browser_offline" : error ? classifyApiError(error.code, error.status) : "online";
  const evaluation = useMemo(() => evaluateHousehold({
    now,
    app: { connection, lastOkAt: lastOk },
    server: data ? {
      state: data.state, isDemonstration,
      device: data.device ? { kind: data.device.kind, online: data.device.online, lastSeenAt: data.device.lastSeenAt, valveReported: data.device.valveReported,
        valveMode: data.device.valveMode, valveValidated: data.device.valveValidated } : null,
      activeIncidents: data.activeIncidents ?? [],
      command: data.command ? { status: data.command.status, isSimulation: data.command.isSimulation } : null,
      simulationRunning: data.simulation?.status === "running",
    } : null,
  }), [data, connection, lastOk, now, isDemonstration]);
  const stale = !!error || !lastOk || !online || evaluation.dataStale;
  return <StatusCtx.Provider value={{ status: data, stale, reload, evaluation, connection, lastOk, isDemonstration }}>{children}</StatusCtx.Provider>;
}
export const useStatus = () => useContext(StatusCtx);
