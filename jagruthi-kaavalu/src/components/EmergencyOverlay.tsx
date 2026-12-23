"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { AlertTriangle, ChevronRight, Info, Phone, X } from "lucide-react";
import { useStatus } from "./StatusProvider";
import { ShutoffButton } from "./ShutoffButton";
import { EMERGENCY_EVENT } from "./Tour";
import { Badge } from "./ui/Badge";
import { ResponseButtons } from "./household/ResponseButtons";
import { pastAt } from "@/lib/client/time";

/** Emergency view for an active possible-leak incident (Phase 5).
 *  - Genuine incidents take precedence over practice ones (server read model) and over tours.
 *  - Leaving comes first: the first sentence says so, and nothing has to be completed in the app.
 *  - Closing only hides the screen; a red banner stays until the incident is recorded as resolved.
 *  - No looping animation or flashing; focus moves to the heading once, Escape hides, focus returns.
 *  - "Seen" never means resolved, gas off, evacuated or safe; the screen says so. */
export function EmergencyOverlay() {
  const t = useTranslations();
  const f = useFormatter();
  const now = useNow({ updateInterval: 15_000 });
  const { status, reload, evaluation } = useStatus();
  const leak = status?.activeLeak;
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);
  const open = !!leak && hiddenFor !== leak.id;
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<Element | null>(null);

  // Marks the document while ANY genuine incident is unresolved (open or minimised): tours and practice
  // read this and stay out of the way.
  useEffect(() => {
    const genuine = !!leak && !leak.isSimulation;
    if (genuine) document.documentElement.dataset.emergency = "active"; else delete document.documentElement.dataset.emergency;
    return () => { delete document.documentElement.dataset.emergency; };
  }, [leak]);

  // While minimised, the red banner takes its own space at the top (the header moves below it), so the
  // header's controls stay visible and usable.
  useEffect(() => {
    const on = !!leak && !open;
    if (on) document.documentElement.dataset.alertBanner = "on"; else delete document.documentElement.dataset.alertBanner;
    return () => { delete document.documentElement.dataset.alertBanner; };
  }, [leak, open]);

  useEffect(() => {
    if (!open) return;
    window.dispatchEvent(new Event(EMERGENCY_EVENT));
    opener.current = document.activeElement;
    heading.current?.focus({ preventScroll: true });
    if (!leak!.isSimulation && "vibrate" in navigator) try { navigator.vibrate?.([300, 150, 300]); } catch { /* not supported */ }
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setHiddenFor(leak!.id); };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); if (opener.current instanceof HTMLElement && opener.current.isConnected) opener.current.focus({ preventScroll: true }); };
  }, [open, leak?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!leak) return null;
  const practice = leak.isSimulation;
  // raised by the experimental anomaly rule alone: never presented as a confirmed leak or fire
  const exp = !practice && !!leak.experimental;
  const title = practice ? t("p5.em.practiceTitle") : exp ? t("live.expTitle") : t("emergency.title");
  const device = status?.device;
  const appUnknown = evaluation && evaluation.application !== "online";

  if (!open) {
    return (
      <button onClick={() => setHiddenFor(null)} data-testid="emergency-banner"
        className={`fixed inset-x-0 top-0 z-40 flex h-[var(--alert-banner-h)] items-center justify-center gap-2 px-4 text-sm font-semibold text-white shadow-[var(--shadow-lg)] ${practice ? "bg-info" : "bg-danger"}`} style={{ paddingTop: "var(--safe-top)" }}>
        <AlertTriangle size={18} aria-hidden /> {title}
      </button>
    );
  }

  return (
    <div role="alertdialog" aria-modal="true" aria-labelledby="em-title" aria-describedby="em-first" data-emergency-open="true" data-practice={practice ? "true" : "false"}
      className="fade-in fixed inset-0 z-50 overflow-y-auto overscroll-contain bg-danger-soft">
      <div className="mx-auto flex min-h-full max-w-lg flex-col gap-4 p-5" style={{ paddingTop: "calc(var(--safe-top) + 1.25rem)", paddingBottom: "calc(var(--safe-bottom) + 1.25rem)" }}>
        <div className="flex items-start justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            {practice && <Badge tone="info">{t("p5.prov.practice")}</Badge>}
            {leak.software && <Badge tone="warn">{t("p5.prov.device_test")}</Badge>}
            {exp && <Badge tone="gold">{t("live.expShort")}</Badge>}
          </div>
          <button onClick={() => setHiddenFor(leak.id)} className="btn btn-ghost btn-sm -mr-2 text-ink-2" aria-label={`${t("common.close")}: ${t("p5.em.hide")}`}><X size={20} aria-hidden /><span className="sr-only sm:not-sr-only">{t("common.close")}</span></button>
        </div>
        <p id="em-first" className="rounded-2xl bg-danger px-4 py-3 text-base font-bold leading-snug text-white">{t("p5.em.leaveFirst")}</p>
        <div className="flex items-center gap-3 text-danger">
          <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-bg-2 shadow-[var(--shadow-sm)]"><AlertTriangle size={34} aria-hidden /></span>
          <h1 id="em-title" ref={heading} tabIndex={-1} className="text-3xl font-extrabold leading-tight outline-none">{title}</h1>
        </div>
        <p className="text-lg font-medium">{practice ? t("p5.em.practiceBody") : exp ? t("live.expBody") : t("emergency.body")}</p>
        <dl className="card grid grid-cols-2 gap-3 p-4 text-sm">
          <div><dt className="muted">{t("emergency.time")}</dt><dd className="font-semibold">{f.dateTime(new Date(leak.startedAt), { timeStyle: "short", dateStyle: "medium" })}
            <span className="muted block text-xs font-normal">{f.relativeTime(pastAt(leak.startedAt, now), now)}</span></dd></div>
          <div><dt className="muted">{t("p5.em.monitoring")}</dt><dd className="font-semibold">
            {appUnknown ? t("p5.em.monitoringUnknown") : device?.online ? t("p5.em.monitoringOk") : t("p5.em.monitoringLost")}</dd></div>
          <div className="col-span-2"><dt className="muted">{t("p5.incident.device")}</dt><dd className="text-xs">{t("p5.em.evidence", { device: device?.name ?? "—" })}</dd></div>
        </dl>

        <section className="card p-4" aria-labelledby="em-steps">
          <h2 id="em-steps" className="mb-3 text-lg font-bold">{t("emergency.steps")}</h2>
          <ol className="space-y-2.5">
            {(["s1", "s2", "s3", "s4", "s5", "s6"] as const).map((k, i) => (
              <li key={k} className="flex gap-3"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-danger text-sm font-bold text-white" aria-hidden>{i + 1}</span><span className="pt-0.5">{t(`emergency.${k}`)}</span></li>
            ))}
          </ol>
          <a href="tel:1906" className="btn btn-danger mt-4 w-full min-h-12"><Phone size={18} aria-hidden />{t("p5.em.call")}</a>
          <p className="muted mt-1.5 text-center text-xs">{t("p5.em.callNote")}</p>
        </section>

        <section className="card p-4" aria-labelledby="em-shut">
          <h2 id="em-shut" className="sr-only">{t("p5.cmd.title")}</h2>
          <ShutoffButton big label={t("emergency.shutOff")} />
        </section>

        <section className="card p-4" aria-labelledby="em-fam">
          <h2 id="em-fam" className="font-bold">{t("p5.em.respondTitle")}</h2>
          <p className="muted mb-3 text-sm">{t("p5.em.respondHint")}</p>
          <ResponseButtons alertId={leak.id} ackedByMe={leak.ackedByMe} myResponse={leak.myResponse} onDone={reload} />
          <p className="mt-3 text-sm" data-testid="family-summary">{t("p5.em.summary", { acked: leak.ackCount, outside: leak.outsideCount, assistance: leak.assistanceCount })}</p>
          <p className="muted mt-2 flex items-start gap-1.5 text-xs"><Info size={13} className="mt-0.5 shrink-0" aria-hidden />{t("p5.em.ackMeaning")}</p>
        </section>

        <Link href={`/app/alerts/${leak.id}`} className="btn btn-secondary" onClick={() => setHiddenFor(leak.id)}>{t("p5.em.details")}<ChevronRight size={18} aria-hidden /></Link>
        <p className="muted text-center text-xs">{t("meta.prototype")}</p>
      </div>
    </div>
  );
}
