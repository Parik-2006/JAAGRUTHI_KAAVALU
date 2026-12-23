"use client";
import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangle, CheckCircle2, CloudOff, Cpu, DatabaseZap, FlaskConical, Hourglass, Loader2, LogIn, ShieldAlert, ShieldCheck, UserX, WifiOff } from "lucide-react";
import { HERO_TONE, type HeroState, type Provenance } from "@/lib/domain/household-status";
import { Badge } from "@/components/ui/Badge";

const ICON: Record<HeroState, typeof ShieldCheck> = {
  no_device: Cpu, unavailable: CloudOff, offline: WifiOff, warming_up: Hourglass, sensor_fault: ShieldAlert,
  no_warning: ShieldCheck, possible_leak: AlertTriangle, shutoff_requested: Loader2, shutoff_executed: CheckCircle2, isolation_unverified: ShieldAlert,
  practice: FlaskConical, browser_offline: WifiOff, server_unavailable: CloudOff, tenant_unavailable: DatabaseZap, session_expired: LogIn, access_revoked: UserX,
};
const PANEL = {
  ok: "bg-accent-soft border-accent/25", warn: "bg-warn-soft border-warn/30", danger: "bg-danger-soft border-danger/45",
  info: "bg-info-soft border-info/25", muted: "bg-surface border-line",
} as const;
const INK = { ok: "text-accent-strong", warn: "text-warn", danger: "text-danger", info: "text-info", muted: "text-ink-2" } as const;

/** The household's single headline status (Phase 5 engine: lib/domain/household-status.ts). Every state
 *  pairs colour with an icon and words, so meaning never depends on colour alone. There is no looping
 *  animation: the urgent state is distinguished by colour, border, icon and heading, not by flashing. */
export function StatusHero({ state, provenance, updated, note, action, experimental }: { state: HeroState; provenance?: Provenance; updated?: string | null; note?: ReactNode; action?: ReactNode;
  /** the active incident was raised by the provisional experimental rule alone */ experimental?: boolean }) {
  const t = useTranslations();
  const Icon = ICON[state];
  const tone = HERO_TONE[state];
  const practice = provenance === "practice" && (state === "possible_leak" || state === "practice" || state.startsWith("shutoff"));
  return (
    <section data-tour="home-1" aria-labelledby="status-title" data-hero-state={state}
      className={`relative overflow-hidden rounded-panel border-2 p-5 sm:p-6 ${PANEL[tone]}`}>
      <div aria-live="polite" aria-atomic="true">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className={`text-sm font-semibold ${INK[tone]}`}>{t("home.safetyStatus")}</p>
          <div className="flex flex-wrap items-center gap-1.5">
            {practice && <Badge tone="info">{t("p5.prov.practice")}</Badge>}
            {provenance === "device_test" && <Badge tone="warn">{t("p5.prov.device_test")}</Badge>}
            {provenance === "demonstration" && <Badge tone="gold">{t("p5.prov.demonstration")}</Badge>}
            {updated && <p className="text-xs font-medium text-ink-2">{t("common.updatedAgo", { time: updated })}</p>}
          </div>
        </div>
        <div className="mt-4 flex items-center gap-4">
          <span className={`flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-bg-2 shadow-[var(--shadow-sm)] ${INK[tone]}`}>
            <Icon size={36} strokeWidth={2} aria-hidden />
          </span>
          <h2 id="status-title" className={`text-[1.6rem] font-extrabold leading-tight sm:text-3xl ${INK[tone]}`}>
            {practice && state === "possible_leak" ? t("p5.em.practiceTitle") : experimental && state === "possible_leak" ? t("live.expTitle") : t(`status.${state}.title`)}
          </h2>
        </div>
        <p className="mt-3 text-ink">{practice && state === "possible_leak" ? t("p5.em.practiceBody") : experimental && state === "possible_leak" ? t("live.expBody") : t(`status.${state}.body`)}</p>
        {note && <div className="mt-2 text-sm font-medium text-ink">{note}</div>}
      </div>
      {action && <div className="mt-4">{action}</div>}
    </section>
  );
}
