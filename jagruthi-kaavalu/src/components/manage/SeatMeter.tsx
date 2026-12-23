"use client";
import { useTranslations } from "next-intl";
import { Crown, Clock, UserRound } from "lucide-react";

export type Seats = { total: number; used: number; pending: number; adminHasSeat: boolean };

/** Family-seat capacity: three seats (in use / held by a pending invitation / free) and the
 *  administrator shown separately, with whether they also use a seat. Every state is spelled
 *  out in text, so colour is never the only signal. */
export function SeatMeter({ seats, adminName, compact = false }: { seats: Seats; adminName?: string; compact?: boolean }) {
  const t = useTranslations("family");
  const free = Math.max(0, seats.total - seats.used - seats.pending);
  const slots = Array.from({ length: seats.total }, (_, i) => (i < seats.used ? "used" : i < seats.used + seats.pending ? "held" : "free"));
  return (
    <div data-tour="family-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="font-semibold">{t("seatsSummary", { used: seats.used, total: seats.total })}</p>
        <p className="muted text-sm">{t("seatsFree", { count: free })}</p>
      </div>
      <ol className="mt-3 grid grid-cols-3 gap-2" aria-label={t("seatsTitle")}>
        {slots.map((s, i) => (
          <li key={i} data-seat={s} className={`flex min-h-12 items-center justify-center gap-1.5 rounded-xl border px-1.5 text-center text-xs font-semibold leading-tight
            ${s === "used" ? "border-accent/30 bg-accent-soft text-accent-strong" : s === "held" ? "border-dashed border-gold bg-gold-soft text-gold-text" : "border-dashed border-line text-ink-2"}`}>
            {s === "used" ? <UserRound size={15} aria-hidden /> : s === "held" ? <Clock size={15} aria-hidden /> : null}
            <span>{t(s === "used" ? "seatUsed" : s === "held" ? "seatHeld" : "seatFree")}</span>
          </li>
        ))}
      </ol>
      {seats.pending > 0 && <p className="mt-2 text-sm text-gold-text">{t("seatsPending", { count: seats.pending })}</p>}
      {!compact && (
        <p className="mt-3 flex items-start gap-2 rounded-xl bg-surface px-3 py-2 text-sm">
          <Crown size={16} className="mt-0.5 shrink-0 text-gold-text" aria-hidden />
          <span><span className="font-semibold">{t("admin")}{adminName ? `: ${adminName}` : ""}</span>
            <span className="muted block">{seats.adminHasSeat ? t("adminWithSeat") : t("adminManageOnly")}</span></span>
        </p>
      )}
    </div>
  );
}
