import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ArrowRight, BellRing, MailOpen, Power, ShieldCheck } from "lucide-react";
import { BrandLogo } from "@/components/branding/BrandLogo";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { getCurrentUser } from "@/lib/server/auth";

const FEATURES = [["f1", ShieldCheck], ["f2", BellRing], ["f3", Power]] as const;

/** Welcome. On phones the order is brand → language and actions → features, so "Get started"
 *  sits in the first screenful; on large screens brand and features sit left, actions right. */
export default async function Welcome() {
  const user = await getCurrentUser().catch(() => null);
  if (user) redirect(user.membership ? "/app" : user.systemRole === "system_admin" ? "/system" : "/onboarding");
  const t = await getTranslations();
  return (
    <main id="main" className="mx-auto grid min-h-dvh max-w-5xl content-start gap-5 px-5 lg:grid-cols-[1.05fr_1fr] lg:content-center lg:gap-x-14 lg:gap-y-6 lg:px-8"
      style={{ paddingTop: "calc(var(--safe-top) + 1.25rem)", paddingBottom: "calc(var(--safe-bottom) + 1.5rem)" }}>
      {/* 1. Brand. The logo carries the Kannada and English names, so they are not repeated as text. */}
      <section className="fade-up flex flex-col items-center text-center lg:col-start-1 lg:row-start-1 lg:items-start lg:self-end lg:text-left">
        <BrandLogo size={168} priority alt={`${t("meta.name")} — ${t("meta.nameKn")}`} className="h-28 w-28 sm:h-36 sm:w-36 lg:h-44 lg:w-44" />
        <p className="mt-3 text-sm font-semibold text-gold-text">{t("meta.tagline")}</p>
        <h1 className="mt-2 max-w-md text-[1.45rem] font-bold leading-tight sm:text-3xl">{t("welcome.title")}</h1>
        <p className="muted mt-2 max-w-md text-[0.95rem]">{t("welcome.body")}</p>
      </section>

      {/* 2. Language and actions: first screenful on common phones */}
      <section className="card fade-up w-full max-w-md justify-self-center p-4 sm:p-6 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-center" style={{ animationDelay: "80ms" }} aria-labelledby="lang-h">
        <h2 id="lang-h" className="label text-sm">{t("welcome.chooseLanguage")}</h2>
        <LanguageSwitcher variant="buttons" />
        <div className="mt-4 grid gap-2.5">
          <Link href="/auth/register" className="btn btn-primary btn-lg">{t("welcome.getStarted")}<ArrowRight size={20} aria-hidden /></Link>
          <Link href="/auth/login" className="btn btn-secondary">{t("welcome.login")}</Link>
        </div>
        <div className="mt-4 flex items-start gap-3 rounded-2xl bg-surface p-3">
          <MailOpen size={18} className="mt-0.5 shrink-0 text-ink-2" aria-hidden />
          <p className="text-sm"><span className="block font-semibold">{t("auth.joinHousehold")}</span><span className="muted">{t("auth.joinHouseholdBody")}</span></p>
        </div>
      </section>

      {/* 3. What it does */}
      <ul className="stagger mx-auto grid w-full max-w-md gap-2 lg:col-start-1 lg:row-start-2 lg:mx-0 lg:self-start">
        {FEATURES.map(([k, Icon]) => (
          <li key={k} className="flex items-center gap-3 rounded-2xl bg-bg-2/70 p-2 pr-3 ring-1 ring-line/70">
            <span className="icon-tile h-9 w-9 rounded-[11px]"><Icon size={18} aria-hidden /></span>
            <span className="text-sm font-medium">{t(`welcome.${k}`)}</span>
          </li>
        ))}
      </ul>

      <p className="muted text-center text-xs lg:col-span-2">{t("meta.prototype")}</p>
    </main>
  );
}
