"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Re-renders the current server page every `seconds` while it is open (used while a household's
 *  database is being prepared). Stops when the page is left or hidden. */
export function AutoRefresh({ seconds, label }: { seconds: number; label: string }) {
  const router = useRouter();
  useEffect(() => {
    const id = window.setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, seconds * 1000);
    return () => window.clearInterval(id);
  }, [router, seconds]);
  return <p className="muted text-sm" role="status">{label}</p>;
}
