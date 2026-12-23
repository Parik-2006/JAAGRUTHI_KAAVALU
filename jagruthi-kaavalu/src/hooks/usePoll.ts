"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/client/api";

/** Polls an endpoint while the page is visible (Phase 5 reliability rules):
 *  - one request at a time (no overlap); a request started later always wins (sequence guard), so an
 *    older response can never overwrite newer data;
 *  - requests are aborted when the component unmounts or the path changes;
 *  - on failure the interval backs off (×2, at most 30 s) and returns to normal after a success;
 *  - refreshes at once when the tab becomes visible again, the window regains focus or the browser
 *    comes back online;
 *  - polling stops on 401/403/404 (signed out, removed from the household): retrying cannot help and
 *    the caller shows that state;
 *  - the last good value is kept on failure, with `lastOk` and `error` so the UI never presents old
 *    data as current. */
export function usePoll<T>(path: string | null, intervalMs: number, initial?: T, initialAt?: number) {
  const [data, setData] = useState<T | undefined>(initial);
  const [error, setError] = useState<ApiError | null>(null);
  // `initialAt` must come from the server render (e.g. the payload's own timestamp): reading the clock here
  // gives the server and the browser different values and breaks hydration (React #418).
  const [lastOk, setLastOk] = useState<number | null>(initial ? (initialAt ?? null) : null);
  const seq = useRef(0);
  const applied = useRef(0);
  const inflight = useRef<AbortController | null>(null);
  const failures = useRef(0);
  const stopped = useRef(false);

  const load = useCallback(async () => {
    if (!path) return;
    if (inflight.current) inflight.current.abort();   // a newer request supersedes the older one
    const ac = new AbortController();
    inflight.current = ac;
    const my = ++seq.current;
    try {
      const d = await api<T>(path, { signal: ac.signal });
      if (my < applied.current) return;
      applied.current = my;
      failures.current = 0;
      stopped.current = false;
      setData(d); setError(null); setLastOk(Date.now());
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
      if (my < applied.current) return;
      applied.current = my;
      failures.current++;
      if (e instanceof ApiError) {
        setError(e);
        if (e.status === 401 || e.status === 403 || e.status === 404) stopped.current = true;
      }
    } finally {
      if (inflight.current === ac) inflight.current = null;
    }
  }, [path]);

  useEffect(() => {
    if (!path) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const next = () => Math.min(30_000, intervalMs * 2 ** Math.min(failures.current, 3));
    const loop = async () => {
      if (!alive) return;
      if (document.visibilityState === "visible" && !stopped.current && !inflight.current) await load();
      if (alive) timer = setTimeout(loop, next());
    };
    timer = setTimeout(loop, initial ? intervalMs : 0);
    const now = () => { if (document.visibilityState === "visible" && !stopped.current) load(); };
    document.addEventListener("visibilitychange", now);
    window.addEventListener("focus", now);
    window.addEventListener("online", now);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      inflight.current?.abort();
      document.removeEventListener("visibilitychange", now);
      window.removeEventListener("focus", now);
      window.removeEventListener("online", now);
    };
  }, [path, intervalMs, load]); // eslint-disable-line react-hooks/exhaustive-deps

  return { data, error, lastOk, reload: load };
}
