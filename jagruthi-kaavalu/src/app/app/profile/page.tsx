import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChevronRight, Home, Languages, Settings2, ShieldCheck } from "lucide-react";
import { requirePageUser } from "@/lib/server/auth";
import { preferences, tutorialState } from "@/lib/server/queries";
import { PageHeader } from "@/components/PageHeader";
import { Tour } from "@/components/Tour";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { ProfileClient } from "@/components/household/ProfileClient";
import { SecuritySettings } from "@/components/household/SecuritySettings";
import { authMode } from "@/lib/server/auth";
import { Badge } from "@/components/ui/Badge";

export default async function ProfilePage() {
  const user = (await requirePageUser());
  const [t, prefs, done] = await Promise.all([getTranslations(), preferences(user.id), tutorialState(user.id)]);
  const isAdmin = user.membership?.role === "admin";
  const initials = user.displayName.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
  return (
    <>
      <PageHeader title={t("profile.title")} tour={<Tour tourKey="profile" completed={done.includes("profile")} />} />
      <div className="space-y-5">
        {/* Who you are and which household you belong to */}
        <section className="card p-4 sm:p-5">
          <div className="flex items-center gap-4">
            <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-brand text-lg font-bold text-white" aria-hidden>{initials}</span>
            <div className="min-w-0">
              <p className="truncate text-lg font-bold">{user.displayName}</p>
              <p className="muted truncate text-sm">{user.email}</p>
            </div>
          </div>
          <dl className="mt-4 grid gap-2 sm:grid-cols-2">
            {/* dt/dd are direct children of each row div, as the HTML content model requires */}
            <div className="relative min-w-0 rounded-2xl bg-surface p-3 pl-11">
              <dt className="muted text-xs"><Home size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-2" aria-hidden />{t("profile.household")}</dt>
              <dd className="truncate font-semibold">{user.membership?.householdName}</dd></div>
            <div className="relative min-w-0 rounded-2xl bg-surface p-3 pl-11">
              <dt className="muted text-xs"><ShieldCheck size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-2" aria-hidden />{t("profile.role")}</dt>
              <dd><Badge tone={isAdmin ? "gold" : "ok"}>{isAdmin ? t("profile.roleAdmin") : t("profile.roleMember")}</Badge></dd></div>
          </dl>
          {isAdmin && (
            <Link href="/app/manage" className="mt-3 flex min-h-14 items-center gap-3 rounded-2xl border border-line px-3 py-2.5 hover:bg-surface">
              <span className="icon-tile"><Settings2 size={20} aria-hidden /></span>
              <span className="min-w-0 flex-1"><span className="block font-semibold">{t("nav.manage")}</span><span className="muted block text-sm">{t("profile.manageBody")}</span></span>
              <ChevronRight size={20} className="shrink-0 text-ink-2" aria-hidden />
            </Link>
          )}
        </section>

        <section className="card p-4 sm:p-5" data-tour="profile-0" aria-labelledby="lang-h">
          <h2 id="lang-h" className="section-title mb-3 flex items-center gap-2"><Languages size={20} className="text-accent" aria-hidden />{t("common.language")}</h2>
          <LanguageSwitcher variant="buttons" />
        </section>
        {authMode() === "local" && <SecuritySettings />}
        <ProfileClient prefs={prefs} isAdmin={isAdmin} vapidKey={process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? ""} version={process.env.npm_package_version ?? "0.1.0"} />
      </div>
    </>
  );
}
