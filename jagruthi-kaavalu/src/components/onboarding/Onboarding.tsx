"use client";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ArrowLeft, ArrowRight, Check, Cpu, FlaskConical, Home, Loader2, Users } from "lucide-react";
import { Field } from "@/components/ui/Field";
import { Badge } from "@/components/ui/Badge";
import { api } from "@/lib/client/api";
import { useErrorText } from "@/components/useErrorText";
import { InviteForm } from "@/components/manage/InviteForm";

const STEPS = [["stepHousehold", Home], ["stepDevice", Cpu], ["stepFamily", Users]] as const;

/** Step indicator: numbered dots with labels; completed steps show a tick. */
function Stepper({ step }: { step: number }) {
  const t = useTranslations("onboarding");
  return (
    <div>
      <p className="eyebrow" aria-live="polite">{t("step", { n: step, total: 3 })}</p>
      <ol className="mt-3 grid grid-cols-3 gap-2" aria-label={t("step", { n: step, total: 3 })}>
        {STEPS.map(([k], i) => {
          const n = i + 1; const done = n < step; const cur = n === step;
          return (
            <li key={k} aria-current={cur ? "step" : undefined} className="flex flex-col gap-1.5">
              <span className={`h-1.5 rounded-full transition-colors duration-300 ${n <= step ? "bg-accent" : "bg-line"}`} aria-hidden />
              <span className={`flex items-center gap-1.5 text-xs font-semibold sm:text-sm ${cur ? "text-accent-strong" : done ? "text-ink" : "text-ink-2"}`}>
                <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[0.7rem] ${done ? "bg-accent text-white" : cur ? "bg-accent-soft text-accent-strong ring-1 ring-accent/40" : "bg-surface text-ink-2"}`} aria-hidden>
                  {done ? <Check size={12} strokeWidth={3} /> : n}
                </span>
                <span className="truncate">{t(k)}</span>
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function StepTitle({ icon: Icon, title, body }: { icon: typeof Home; title: string; body?: string }) {
  return (
    <div className="flex items-start gap-3">
      <span className="icon-tile icon-tile-lg"><Icon size={24} aria-hidden /></span>
      <div className="min-w-0"><h1 className="text-2xl font-bold leading-tight">{title}</h1>{body && <p className="muted mt-1">{body}</p>}</div>
    </div>
  );
}

export function Onboarding({ initialStep }: { initialStep: 1 | 2 | 3 | number }) {
  const t = useTranslations();
  const err = useErrorText();
  const router = useRouter();
  const [step, setStep] = useState(initialStep);
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, fn: () => Promise<unknown>, next: number) => {
    setBusy(key);
    try { await fn(); setStep(next); router.refresh(); } catch (e) { toast.error(err(e)); } finally { setBusy(null); }
  };
  const spin = (k: string) => busy === k && <Loader2 size={18} className="animate-spin" aria-hidden />;

  return (
    <div className="space-y-6">
      <Stepper step={step} />
      <div key={step} className="fade-up space-y-5">
        {step === 1 && (
          <form className="space-y-5" onSubmit={(e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const name = String(new FormData(e.currentTarget).get("name")); run("create", async () => { await api("/api/household", { body: { name } }); toast.success(t("onboarding.householdDone")); }, 2); }}>
            <StepTitle icon={Home} title={t("onboarding.householdTitle")} body={t("onboarding.householdBody")} />
            <div className="card p-5">
              <Field id="name" name="name" required minLength={2} maxLength={60} label={t("onboarding.householdTitle")} placeholder={t("onboarding.householdHint")} autoComplete="off" />
            </div>
            <button className="btn btn-primary btn-lg w-full" disabled={!!busy}>{spin("create")}{t("onboarding.create")}<ArrowRight size={20} aria-hidden /></button>
          </form>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <StepTitle icon={Cpu} title={t("onboarding.deviceTitle")} />
            {/* Physical device: real sensor hardware paired by code */}
            <form className="card space-y-4 border-2 border-accent/25 p-5" onSubmit={(e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const code = String(new FormData(e.currentTarget).get("code")); run("pair", async () => { await api("/api/household/devices/pair", { body: { code } }); toast.success(t("onboarding.paired")); }, 3); }}>
              <div className="flex items-start gap-3">
                <span className="icon-tile"><Cpu size={20} aria-hidden /></span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2"><h2 className="font-bold">{t("onboarding.physicalTitle")}</h2><Badge tone="ok" dot>{t("onboarding.physicalTag")}</Badge></div>
                  <p className="muted mt-1 text-sm">{t("onboarding.deviceBody")}</p>
                </div>
              </div>
              <Field id="code" name="code" required autoCapitalize="characters" autoComplete="off" inputMode="text" maxLength={12} spellCheck={false}
                label={t("onboarding.pairingCode")} className="input text-center font-mono text-xl tracking-[0.35em] uppercase" placeholder="••••••••" />
              <button className="btn btn-primary w-full" disabled={!!busy}>{spin("pair")}{t("onboarding.pair")}</button>
            </form>

            {/* Virtual device: practice only, never protection */}
            <div className="card-flat space-y-3 border-dashed p-5">
              <div className="flex items-start gap-3">
                <span className="icon-tile bg-info-soft text-info"><FlaskConical size={20} aria-hidden /></span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2"><h2 className="font-bold">{t("onboarding.virtualTitle")}</h2><Badge tone="info" dot>{t("onboarding.practiceTag")}</Badge></div>
                  <p className="muted mt-1 text-sm">{t("onboarding.virtualBody")}</p>
                  <p className="mt-1 text-sm font-semibold text-info">{t("onboarding.virtualNote")}</p>
                </div>
              </div>
              <button className="btn btn-secondary w-full" disabled={!!busy} onClick={() => run("virtual", () => api("/api/household/devices/virtual", { body: {} }), 3)}>{spin("virtual")}{t("onboarding.useVirtual")}</button>
            </div>
            <button className="btn btn-ghost w-full" onClick={() => setStep(3)} disabled={!!busy}>{t("onboarding.skip")}</button>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-5">
            <StepTitle icon={Users} title={t("onboarding.inviteTitle")} body={t("onboarding.inviteBody")} />
            <div className="card p-5"><InviteForm /></div>
            <div className="grid grid-cols-[auto_1fr] gap-2">
              <button className="btn btn-secondary" onClick={() => setStep(2)} aria-label={t("common.back")}><ArrowLeft size={18} aria-hidden /><span className="hidden sm:inline">{t("common.back")}</span></button>
              <button className="btn btn-primary btn-lg" onClick={() => window.location.assign("/app")}>{t("onboarding.finish")}<ArrowRight size={20} aria-hidden /></button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
