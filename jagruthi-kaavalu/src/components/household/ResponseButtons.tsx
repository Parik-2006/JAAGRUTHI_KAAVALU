"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { CheckCircle2, DoorOpen, HandHelping, Loader2 } from "lucide-react";
import { api } from "@/lib/client/api";

type Status = "acknowledged" | "outside" | "needs_assistance";
const ICON = { acknowledged: CheckCircle2, outside: DoorOpen, needs_assistance: HandHelping } as const;

/** Optional, self-reported family coordination for an ACTIVE incident. None of these buttons contacts
 *  anyone, closes anything or ends the incident; failures are shown (never silently swallowed). */
export function ResponseButtons({ alertId, ackedByMe, myResponse, onDone, practice = false }: {
  alertId: string; ackedByMe: boolean; myResponse: "outside" | "needs_assistance" | null; onDone: () => void; practice?: boolean;
}) {
  const t = useTranslations();
  const [busy, setBusy] = useState<Status | null>(null);
  const send = async (status: Status) => {
    setBusy(status);
    try { await api(`/api/alerts/${alertId}/respond`, { body: { status } }); onDone(); }
    catch { toast.error(t("p5.em.respondFailed")); }
    finally { setBusy(null); }
  };
  const current: Status | null = myResponse ?? (ackedByMe ? "acknowledged" : null);
  return (
    <div className="space-y-2" data-testid="response-buttons">
      <div className="grid gap-2 sm:grid-cols-3">
        {(["acknowledged", "outside", "needs_assistance"] as const).map((s) => {
          const Icon = ICON[s];
          const on = current === s || (s === "acknowledged" && ackedByMe);
          return (
            <button key={s} type="button" className={`btn min-h-12 ${on ? "btn-primary" : "btn-secondary"}`} aria-pressed={on}
              disabled={busy !== null || (s === "acknowledged" && ackedByMe)} onClick={() => send(s)} data-response={s}>
              {busy === s ? <Loader2 size={18} className="animate-spin" aria-hidden /> : <Icon size={18} aria-hidden />}
              {s === "acknowledged" && ackedByMe ? t("alerts.acknowledged") : t(`p5.act.${s}`)}
            </button>
          );
        })}
      </div>
      {current && current !== "acknowledged" && <p className="text-sm font-semibold" role="status">{t("p5.em.yourStatus", { status: t(`p5.resp.${current}`) })}</p>}
      {practice && <p className="muted text-xs">{t("p5.em.practiceBody")}</p>}
    </div>
  );
}
