import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { AlertTriangle, BookOpen, ChevronDown, CircleHelp, ClipboardCheck, CloudOff, DoorOpen, FlaskConical, GraduationCap, Info, Phone, Power, ShieldQuestion } from "lucide-react";
import { requirePageUser } from "@/lib/server/auth";
import { tutorialState } from "@/lib/server/queries";
import { PageHeader } from "@/components/PageHeader";
import { Tour } from "@/components/Tour";
import { TutorialControls } from "@/components/household/TutorialControls";
import { Checklist } from "@/components/help/Checklist";
import { OfflineReadiness } from "@/components/help/OfflineReadiness";

const NUMBERS = [["lpg", "1906"], ["emergency", "112"], ["fire", "101"], ["ambulance", "108"]] as const;

/** Safety & Help. "Leave first", the emergency steps and helpline numbers are always expanded at the top:
 *  nothing critical sits behind an accordion. Sources and the review date are stated (Phase 5, P5-07).
 *  The leak steps themselves are unchanged from the reviewed translations. Below: what the prototype
 *  cannot do, what a shut-off request means, the personal checklist, practice and the offline guide. */
export default async function HelpPage() {
  const user = (await requirePageUser());
  const [t, p, done] = await Promise.all([getTranslations("help"), getTranslations("p5.help"), tutorialState(user.id)]);
  const limits = p.raw("limits") as string[];
  const steps = t.raw("leakSteps") as string[];
  const faq = t.raw("faq") as { q: string; a: string }[];
  const Section = ({ title, body }: { title: string; body: string }) => (
    <details className="group border-b border-line last:border-0">
      <summary className="flex min-h-14 cursor-pointer items-center gap-3 px-4 py-3 font-semibold hover:bg-surface/60">
        <span className="flex-1">{title}</span><ChevronDown size={20} className="chevron shrink-0 text-ink-2" aria-hidden />
      </summary>
      <p className="px-4 pb-4 text-[0.95rem]">{body}</p>
    </details>
  );
  return (
    <>
      <PageHeader title={t("title")} tour={<Tour tourKey="help" completed={done.includes("help")} />} />
      <div className="space-y-5">
        {/* 0. Leave first */}
        <p className="flex items-start gap-3 rounded-panel bg-danger px-4 py-3.5 font-bold leading-snug text-white" data-testid="leave-first">
          <DoorOpen size={24} className="mt-0.5 shrink-0" aria-hidden /><span><span className="block text-lg">{p("leaveFirstTitle")}</span><span className="block font-semibold">{p("leaveFirst")}</span></span>
        </p>
        {/* 1. What to do in a suspected leak: always visible */}
        <section className="overflow-hidden rounded-panel border-2 border-danger/40 bg-danger-soft" data-tour="help-0" aria-labelledby="leak-h">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 bg-danger px-4 py-3 text-white sm:px-5">
            <AlertTriangle size={24} aria-hidden className="shrink-0" />
            <h2 id="leak-h" className="min-w-0 flex-1 scroll-mt-24 text-lg font-bold leading-snug">{t("leakTitle")}</h2>
            {/* The LPG helpline is reachable from the very top of the page */}
            <a href="tel:1906" className="btn btn-sm shrink-0 bg-white font-bold text-danger hover:bg-danger-soft" aria-label={`${t("call", { number: "1906" })} — ${t("lpg")}`}>
              <Phone size={16} aria-hidden />1906</a>
          </div>
          <ol className="space-y-2.5 p-4 sm:p-5">
            {steps.map((s, i) => (
              <li key={i} className="flex gap-3 rounded-2xl bg-bg-2 p-3.5 shadow-[var(--shadow-sm)]">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-danger text-sm font-bold text-white" aria-hidden>{i + 1}</span>
                <span className="pt-1 leading-relaxed">{s}</span>
              </li>
            ))}
          </ol>
          <p className="flex items-start gap-2 px-5 pb-2 text-xs text-ink-2"><Info size={14} className="mt-0.5 shrink-0" aria-hidden />{t("sourceNote")}</p>
          <details className="px-5 pb-4 text-xs text-ink-2" data-testid="sources">
            <summary className="min-h-11 cursor-pointer py-2 font-semibold text-ink">{p("sourcesTitle")}</summary>
            <p className="leading-relaxed">{p("sources")}</p>
          </details>
        </section>

        {/* 2. Emergency numbers: one tap to call */}
        <section aria-labelledby="num-h">
          <h2 id="num-h" className="section-title mb-3 scroll-mt-24">{t("contactsTitle")}</h2>
          <ul className="grid gap-2.5 sm:grid-cols-2">
            {NUMBERS.map(([k, n], i) => (
              <li key={k} className={i === 0 ? "sm:col-span-2" : ""}>
                <a href={`tel:${n}`}
                  className={`card card-link flex min-h-16 items-center gap-3 p-3.5 ${i === 0 ? "border-danger/30" : ""}`}>
                  <span className={`icon-tile ${i === 0 ? "bg-danger text-white" : ""}`}><Phone size={20} aria-hidden /></span>
                  <span className="min-w-0 flex-1"><span className="block text-xl font-bold tracking-wide">{n}</span><span className="muted block text-sm leading-snug">{t(k)}</span></span>
                </a>
              </li>
            ))}
          </ul>
        </section>

        {/* Phase 5: limits, the meaning of a shut-off request, checklist, practice and offline guide */}
        <section className="card p-4 sm:p-5" aria-labelledby="limits-h">
          <h2 id="limits-h" className="section-title mb-2 flex scroll-mt-24 items-center gap-2"><ShieldQuestion size={20} className="text-accent" aria-hidden />{p("limitsTitle")}</h2>
          <ul className="list-disc space-y-1.5 pl-5 text-[0.95rem]">{limits.map((l, i) => <li key={i}>{l}</li>)}</ul>
        </section>
        <section className="card p-4 sm:p-5" aria-labelledby="shutoff-meaning">
          <h2 id="shutoff-meaning" className="section-title mb-2 flex scroll-mt-24 items-center gap-2"><Power size={20} className="text-accent" aria-hidden />{p("shutoffMeaningTitle")}</h2>
          <p className="text-[0.95rem]">{p("shutoffMeaning")}</p>
        </section>
        <section className="card p-4 sm:p-5" aria-labelledby="checklist-h" data-tour="help-1">
          <h2 id="checklist-h" className="section-title mb-1 flex scroll-mt-24 items-center gap-2"><ClipboardCheck size={20} className="text-accent" aria-hidden />{p("checklistTitle")}</h2>
          <Checklist initialDone={done} />
        </section>
        <section className="card flex flex-wrap items-center gap-3 p-4 sm:p-5" aria-labelledby="practice-h" data-tour="help-2">
          <span className="icon-tile bg-info-soft text-info"><FlaskConical size={20} aria-hidden /></span>
          <div className="min-w-0 flex-1"><h2 id="practice-h" className="font-bold">{p("practiceTitle2")}</h2><p className="muted text-sm">{p("practiceBody2")}</p></div>
          <Link href="/app/practice" className="btn btn-primary btn-sm">{p("openPractice")}</Link>
        </section>
        <section className="card p-4 sm:p-5" aria-labelledby="offline-h">
          <h2 id="offline-h" className="section-title mb-2 flex items-center gap-2"><CloudOff size={20} className="text-accent" aria-hidden />{p("offlineGuideTitle")}</h2>
          <OfflineReadiness />
        </section>

        {/* 3. Learn more: collapsible, non-critical */}
        <section aria-labelledby="learn-h">
          <h2 id="learn-h" className="section-title mb-3 flex items-center gap-2"><BookOpen size={20} className="text-accent" aria-hidden />{t("learnTitle")}</h2>
          <div className="card overflow-hidden p-0">
            <Section title={t("howTitle")} body={t("how")} />
            <Section title={t("valveTitle")} body={t("valve")} />
            <Section title={t("offlineTitle")} body={t("offline")} />
            <Section title={t("shutoffTitle")} body={t("shutoff")} />
          </div>
        </section>
        <section aria-labelledby="faq-h">
          <h2 id="faq-h" className="section-title mb-3 flex items-center gap-2"><CircleHelp size={20} className="text-accent" aria-hidden />{t("faqTitle")}</h2>
          <div className="card overflow-hidden p-0">{faq.map((x, i) => <Section key={i} title={x.q} body={x.a} />)}</div>
        </section>

        <section className="card p-4 sm:p-5" data-tour="help-3" aria-labelledby="tut-h">
          <h2 id="tut-h" className="section-title mb-3 flex items-center gap-2"><GraduationCap size={20} className="text-accent" aria-hidden />{t("tutorialsTitle")}</h2>
          <TutorialControls />
        </section>
        <p className="notice notice-muted"><Info size={18} className="mt-0.5 shrink-0" aria-hidden />{t("disclaimer")}</p>
      </div>
    </>
  );
}
