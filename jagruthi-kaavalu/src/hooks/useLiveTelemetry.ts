"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/client/api";
import { mergeReadings, type LiveReading } from "@/lib/domain/live-telemetry";
import type { LiveSnapshot } from "@/lib/server/live";

const KEEP_MS = 15 * 60_000;

export type LiveState = {
  snap: Omit<LiveSnapshot, "readings"> | null;
  readings: LiveReading[];
  error: ApiError | null;
  /** browser time of the last successful response */
  lastOk: number | null;
  /** server clock minus browser clock, measured at the last response (ms) */
  offset: number;
  /** server time of the last successful response (chart windows end here, so they move only with data) */
  serverAt: number | null;
};

/** Incremental live telemetry for the dashboard (same reliability rules as usePoll):
 *  - one request at a time; never overlapping; the next request starts `intervalMs` after the last one ended;
 *  - only readings newer than the highest id held are fetched (`?after=`), merged by id, bounded to 15 min;
 *  - pauses while the tab is hidden, refreshes at once when it becomes visible / online again;
 *  - backs off on failure (×2, at most 30 s) and keeps the last data, flagged by `error`;
 *  - stops on 401/403/404 (signed out, removed from the household);
 *  - aborts its request and clears its timer on unmount (no leaks, no state updates after unmount). */
export function useLiveTelemetry(intervalMs = 2000): LiveState {
  const [state, setState] = useState<LiveState>({ snap: null, readings: [], error: null, lastOk: null, offset: 0, serverAt: null });
  const cursor = useRef<number | null>(null);
  const inflight = useRef<AbortController | null>(null);
  const failures = useRef(0);
  const stopped = useRef(false);
  const alive = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async (): Promise<boolean> => {
    if (inflight.current) return false;
    const ac = new AbortController();
    inflight.current = ac;
    let more = false;
    try {
      const path = cursor.current === null ? "/api/household/live" : `/api/household/live?after=${cursor.current}`;
      const d = await api<LiveSnapshot>(path, { signal: ac.signal });
      if (!alive.current) return false;
      failures.current = 0;
      const now = Date.now();
      const server = Date.parse(d.serverTime);
      const { readings, ...snap } = d;
      if (readings.length) cursor.current = Math.max(cursor.current ?? 0, ...readings.map((r) => r.id));
      // a device change (re-pairing) or an emptied window: start the cursor again from the window
      if (!d.device) cursor.current = null;
      more = d.more;
      setState((s) => ({
        snap,
        readings: d.device ? mergeReadings(s.snap?.device?.id === d.device.id ? s.readings : [], readings, server, KEEP_MS) : [],
        error: null, lastOk: now, offset: server - now, serverAt: server,
      }));
    } catch (e) {
      if ((e as Error).name === "AbortError" || !alive.current) return false;
      failures.current++;
      if (e instanceof ApiError) {
        if (e.status === 401 || e.status === 403 || e.status === 404) stopped.current = true;
        setState((s) => ({ ...s, error: e }));
      } else {
        setState((s) => ({ ...s, error: new ApiError("NETWORK", 0) }));
      }
    } finally {
      if (inflight.current === ac) inflight.current = null;
    }
    return more;
  }, []);

  useEffect(() => {
    alive.current = true;
    const schedule = (ms: number) => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(tick, ms);
    };
    const tick = async () => {
      timer.current = null;
      if (!alive.current) return;
      let more = false;
      if (document.visibilityState === "visible" && !stopped.current) more = await load();
      if (!alive.current) return;
      schedule(more ? 0 : Math.min(30_000, intervalMs * 2 ** Math.min(failures.current, 4)));
    };
    const now = () => {
      if (document.visibilityState !== "visible" || stopped.current || inflight.current) return;
      schedule(0);
    };
    schedule(0);
    document.addEventListener("visibilitychange", now);
    window.addEventListener("online", now);
    return () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
      inflight.current?.abort();
      document.removeEventListener("visibilitychange", now);
      window.removeEventListener("online", now);
    };
  }, [intervalMs, load]);

  return state;
}
