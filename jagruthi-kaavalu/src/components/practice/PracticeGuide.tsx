"use client";
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowLeft, BellOff, CheckCircle2, ChevronRight, CircleDot, FlaskConical, Phone, Play, RotateCcw, ShieldAlert, X } from "lucide-react";
import { api } from "@/lib/client/api";
import { useStatus } from "@/components/StatusProvider";
import { Badge } from "@/components/ui/Badge";
import { HERO_TONE } from "@/lib/domain/household-status";
import { PRACTICE, PRACTICE_STEPS, practiceTourKey, type PracticeScenario } from "@/lib/domain/practice";

const PANEL = { ok: "bg-accent-soft border-accent/25 text-accent-strong", warn: "bg-warn-soft border-warn/30 text-warn", danger: "bg-danger-soft border-danger/45 text-danger",
  info: "bg-info-soft border-info/25 text-info", muted: "bg-surface border-line text-ink-2" } as const;

/** Fictional screen for a scenario: rendered only from the fixture, clearly labelled, with an inert call
 *  button. Nothing here reads or changes real household data. */
function SimulatedScreen({ sc }: { sc: PracticeScenario }) {
  const t = useTranslations();
  const fx = sc.fixture;
  const tone = HERO_TONE[fx.hero];
  return (
    <div className="rounded-panel border-2 border-dashed border-info/50 bg-bg-2 p-3" aria-label={t("p5.practice.simulatedScreen")} data-testid="simulated-screen">
      <p className="eyebrow mb-2 flex items-center gap-1.5 text-info"><FlaskConical size={14} aria-hidden />{t("p5.practice.simulatedScreen")}</p>
      <div className={`rounded-2xl border-2 p-3 ${PANEL[tone]}`}>
        <p className="font-extrabold">{fx.hero === "possible_leak" ? t("status.possible_leak.title") : t(`status.${fx.hero}.title`)}</p>
        <p className="mt-1 text-sm text-ink">{t(`status.${fx.hero}.body`)}</p>
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-2 text-xs">
        <div className="rounded-xl bg-surface p-2"><dt className="muted">{t("home.deviceConnection")}</dt><dd className="font-semibold">{fx.deviceOnline ? t("home.online") : t("home.offline")}</dd></div>
        <div className="rounded-xl bg-surface p-2"><dt className="muted">{t("p5.home.lastContact")}</dt><dd className="font-semibold">{fx.lastSeenMin === null ? t("common.never") : `${fx.lastSeenMin} min`}</dd></div>
        {fx.command && <div className="col-span-2 rounded-xl bg-surface p-2"><dt className="muted">{t("p5.cmd.title")}</dt><dd className="font-semibold">{t(`p5.cmd.${fx.command}`)}</dd></div>}
        {fx.pushHere === "denied" && <div className="col-span-2 flex items-center gap-1.5 rounded-xl bg-surface p-2 font-semibold"><BellOff size={14} aria-hidden />{t("p5.practice.pushDenied")}</div>}
      </dl>
      {fx.family && (
        <div className="mt-2 rounded-xl bg-surface p-2 text-xs">
          <p className="muted mb-1">{t("p5.practice.familyFictional")}</p>
          <ul>{fx.family.map((m) => <li key={m.name} className="flex justify-between gap-2"><span className="font-semibold">{m.name}</span><span>{t(`p5.resp.${m.status}`)}</span></li>)}</ul>
        </div>
      )}
      {fx.hero === "possible_leak" && (
        <div className="mt-2">
          {/* Inert on purpose: no tel: link exists inside practice */}
          <button type="button" disabled aria-disabled="true" className="btn btn-secondary btn-sm w-full opacity-70" data-testid="practice-call"><Phone size={14} aria-hidden />1906</button>
          <p className="muted mt-1 text-center text-xs">{t("p5.practice.callDisabled")}</p>
        </div>
      )}
    </div>
  );
}

/** Guided practice (P5-15): six fictional scenarios, three steps each, explanatory feedback, no score and no
 *  timer. A genuine incident interrupts practice immediately. Completion is stored for the person only. */
export function PracticeGuide({ initialDone }: { initialDone: string[] }) {
  const t = useTranslations();
  const { status } = useStatus();
  const [done, setDone] = useState(() => new Set(initialDone));
  const [active, setActive] = useState<PracticeScenario | null>(null);
  const [step, setStep] = useState(0);
  const [choice, setChoice] = useState<string | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const genuine = !!status?.activeLeak && !status.activeLeak.isSimulation;

  useEffect(() => { if (genuine) setActive(null); }, [genuine]);

  const open = (sc: PracticeScenario) => { setActive(sc); setStep(0); setChoice(null); setSaveFailed(false); };
  const finish = async () => {
    if (!active) return;
    try { await api("/api/me/progress", { body: { kind: "practice", key: active.id, completed: true } }); setDone((s) => new Set(s).add(practiceTourKey(active.id))); }
    catch { setSaveFailed(true); }
    setStep(PRACTICE_STEPS.length);
  };

  if (genuine) {
    return <p className="notice notice-danger" role="alert" data-testid="practice-interrupted"><ShieldAlert size={18} className="mt-0.5 shrink-0" aria-hidden />{t("p5.practice.genuineInterrupt")}</p>;
  }

  if (!active) {
    return (
      <ul className="grid gap-2.5 sm:grid-cols-2" data-tour="practice-1">
        {PRACTICE.map((sc) => {
          const isDone = done.has(practiceTourKey(sc.id));
          return (
            <li key={sc.id}>
              <button type="button" onClick={() => open(sc)} className="card card-link flex w-full items-start gap-3 p-4 text-left" data-scenario={sc.id}>
                <span className={`icon-tile ${isDone ? "bg-accent-soft text-accent" : "bg-info-soft text-info"}`}>{isDone ? <CheckCircle2 size={20} aria-hidden /> : <Play size={20} aria-hidden />}</span>
                <span className="min-w-0 flex-1">
                  <span className="block font-bold leading-snug">{t(`p5.practice.sc.${sc.id}.title`)}</span>
                  <span className="muted block text-sm">{t(`p5.practice.sc.${sc.id}.intro`)}</span>
                  <Badge tone={isDone ? "ok" : "muted"}>{isDone ? t("p5.practice.completed") : t("p5.practice.notCompleted")}</Badge>
                </span>
                <ChevronRight size={18} className="mt-2 shrink-0 text-ink-2" aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
    );
  }

  const k = (x: string) => t(`p5.practice.sc.${active.id}.${x}`);
  const finished = step >= PRACTICE_STEPS.length;
  const picked = active.options.find((o) => o.key === choice);
  return (
    <section className="card p-4 sm:p-5" aria-labelledby="pr-h" data-testid="practice-run" data-scenario={active.id}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <button type="button" className="btn btn-ghost btn-sm -ml-2" onClick={() => setActive(null)}><ArrowLeft size={16} aria-hidden />{t("p5.practice.guidedTitle")}</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setActive(null)} aria-label={t("p5.practice.exit")}><X size={18} aria-hidden /></button>
      </div>
      <h2 id="pr-h" className="text-xl font-bold leading-snug">{k("title")}</h2>
      {!finished && <p className="muted mb-3 text-sm" aria-live="polite">{t("p5.practice.step", { n: step + 1, total: PRACTICE_STEPS.length })} · {t(`p5.practice.${PRACTICE_STEPS[step]!}`)}</p>}

      {!finished && step === 0 && (
        <div className="space-y-3"><p>{k("situation")}</p><SimulatedScreen sc={active} />
          <button type="button" className="btn btn-primary w-full" onClick={() => setStep(1)}>{t("tour.next")}<ChevronRight size={18} aria-hidden /></button></div>
      )}
      {!finished && step === 1 && (
        <div className="space-y-3">
          <p className="font-semibold">{k("question")}</p>
          <div role="radiogroup" aria-label={k("question")} className="space-y-2">
            {active.options.map((o) => (
              <button key={o.key} type="button" role="radio" aria-checked={choice === o.key} onClick={() => setChoice(o.key)} data-option={o.key}
                className={`flex w-full items-start gap-2 rounded-2xl border-2 p-3 text-left ${choice === o.key ? (o.best ? "border-accent bg-accent-soft" : "border-warn bg-warn-soft") : "border-line bg-bg-2"}`}>
                <CircleDot size={18} className="mt-0.5 shrink-0" aria-hidden /><span>{k(o.key)}</span>
              </button>
            ))}
          </div>
          <div aria-live="polite" className="min-h-6 text-sm">
            {picked ? <p data-testid="practice-feedback" data-best={picked.best}><span className="font-bold">{picked.best ? t("p5.practice.best") : t("p5.practice.other")}</span> {k(`f${picked.key}`)}</p>
              : <p className="muted">{t("p5.practice.chooseFirst")}</p>}
          </div>
          <button type="button" className="btn btn-primary w-full" disabled={!picked?.best} onClick={() => setStep(2)}>{t("tour.next")}<ChevronRight size={18} aria-hidden /></button>
        </div>
      )}
      {!finished && step === 2 && (
        <div className="space-y-3"><p className="rounded-2xl bg-info-soft p-3 font-semibold">{k("learn")}</p>
          <button type="button" className="btn btn-primary w-full" onClick={finish}>{t("p5.practice.finish")}</button></div>
      )}
      {finished && (
        <div className="space-y-3" role="status" data-testid="practice-done">
          <p className="flex items-center gap-2 text-lg font-bold text-accent"><CheckCircle2 size={22} aria-hidden />{t("p5.practice.doneTitle")}</p>
          <p className="muted text-sm">{saveFailed ? t("p5.practice.saveFailed") : t("p5.practice.doneBody")}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => open(active)}><RotateCcw size={16} aria-hidden />{t("p5.practice.replay")}</button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setActive(null)}>{t("p5.practice.exit")}</button>
          </div>
        </div>
      )}
    </section>
  );
}
