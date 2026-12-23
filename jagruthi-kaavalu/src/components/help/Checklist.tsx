"use client";
import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Check, ChevronRight, RotateCcw } from "lucide-react";
import { api } from "@/lib/client/api";
import { CHECKLIST, checklistTourKey, type ChecklistKey } from "@/lib/domain/preparedness";

/** Personal preparedness checklist (P5-16): learning progress only, never a score or a certificate.
 *  Each item links to where it is explained. Saving failures are shown; nothing is silently lost. */
export function Checklist({ initialDone }: { initialDone: string[] }) {
  const t = useTranslations("p5.help");
  const [done, setDone] = useState(() => new Set(CHECKLIST.filter((c) => initialDone.includes(checklistTourKey(c.key))).map((c) => c.key)));
  const [busy, setBusy] = useState<string | null>(null);
  const toggle = async (key: ChecklistKey) => {
    const completed = !done.has(key);
    setBusy(key);
    try {
      await api("/api/me/progress", { body: { kind: "checklist", key, completed } });
      setDone((s) => { const n = new Set(s); if (completed) n.add(key); else n.delete(key); return n; });
    } catch { toast.error(t("checklistSaveFailed")); }
    finally { setBusy(null); }
  };
  const reset = async () => {
    try { await api("/api/me/progress", { method: "DELETE" }); setDone(new Set()); } catch { toast.error(t("checklistSaveFailed")); }
  };
  return (
    <div>
      <p className="mb-3 text-sm font-semibold" aria-live="polite" data-testid="checklist-progress">{t("checklistProgress", { done: done.size, total: CHECKLIST.length })}</p>
      <ul className="space-y-2">
        {CHECKLIST.map((c) => {
          const on = done.has(c.key);
          return (
            <li key={c.key} className="flex items-start gap-3 rounded-2xl bg-surface p-3" data-check={c.key}>
              <button type="button" role="checkbox" aria-checked={on} disabled={busy !== null} onClick={() => toggle(c.key)}
                aria-label={`${t(`checklist.${c.key}.t`)}: ${on ? t("done") : t("markDone")}`}
                className={`mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border-2 ${on ? "border-accent bg-accent text-white" : "border-line-strong bg-bg-2"}`}>
                {on && <Check size={22} strokeWidth={3} aria-hidden />}
              </button>
              <div className="min-w-0 flex-1">
                <p className="font-semibold leading-snug">{t(`checklist.${c.key}.t`)}</p>
                <p className="muted text-sm">{t(`checklist.${c.key}.d`)}</p>
              </div>
              <Link href={c.href} className="link inline-flex min-h-11 shrink-0 items-center text-sm font-semibold">{t("review")}<ChevronRight size={16} aria-hidden /></Link>
            </li>
          );
        })}
      </ul>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p className="muted text-xs">{t("checklistNote")}</p>
        {done.size > 0 && <button type="button" className="btn btn-ghost btn-sm" onClick={reset}><RotateCcw size={16} aria-hidden />{t("checklistReset")}</button>}
      </div>
    </div>
  );
}
