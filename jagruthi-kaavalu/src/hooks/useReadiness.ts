"use client";
import { useCallback, useEffect, useState } from "react";
import { usePoll } from "./usePoll";
import { browserPushState, type BrowserPush } from "@/lib/client/push";
import type { Readiness } from "@/lib/server/services/incidents";

/** Household readiness counts: refreshed once a minute (they change rarely), never on the 4 s status poll. */
export function useReadiness() {
  return usePoll<Readiness>("/api/household/readiness", 60_000);
}

/** This browser's push state (support, permission, current subscription). Re-read on focus. */
export function useBrowserPush() {
  const [state, setState] = useState<BrowserPush | null>(null);
  const refresh = useCallback(() => browserPushState().then(setState).catch(() => setState({ supported: false, permission: "unsupported", swAvailable: false, endpoint: null })), []);
  useEffect(() => {
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  return { state, refresh };
}
