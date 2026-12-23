import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Settings2, Wrench, Home } from "lucide-react";
import { AppBrand } from "./branding/AppBrand";
import { LanguageSwitcher } from "./LanguageSwitcher";
import type { CurrentUser } from "@/lib/server/auth";

/** Shared sticky header: compact brand with the household name, then role-specific actions.
 *  Household admins get a quiet switch between family view and management; system admins a
 *  link to the engineering console. Nobody sees an action their role cannot use. */
export async function AppHeader({ user, area }: { user: CurrentUser; area: "app" | "manage" | "system" }) {
  const t = await getTranslations();
  const isAdmin = user.membership?.role === "admin";
  return (
    <header className="app-header">
      <div className="mx-auto flex min-h-[var(--header-h)] max-w-6xl items-center gap-2 px-3 py-1 sm:px-4" style={{ paddingLeft: "max(.75rem, var(--safe-left))", paddingRight: "max(.75rem, var(--safe-right))" }}>
        <AppBrand href={area === "system" ? "/system" : "/app"} name={t("meta.name")} context={area === "system" ? t("plat.title") : null} />
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {isAdmin && area !== "system" && (
            area === "manage"
              ? <Link href="/app" className="btn btn-soft btn-icon sm:px-3" aria-label={t("nav.familyView")} title={t("nav.familyView")}><Home size={20} aria-hidden /><span className="hidden sm:inline">{t("nav.familyView")}</span></Link>
              : <Link href="/app/manage" className="btn btn-soft btn-icon sm:px-3 sm:text-sm" aria-label={t("nav.manage")} title={t("nav.manage")}><Settings2 size={20} aria-hidden /><span className="hidden sm:inline">{t("nav.manage")}</span></Link>
          )}
          {user.systemRole === "system_admin" && area !== "system" && (
            <Link href="/system" className="btn btn-ghost btn-icon" aria-label={t("nav.system")} title={t("nav.system")}><Wrench size={18} aria-hidden /></Link>
          )}
          {area === "system" && user.membership && <Link href="/app" className="btn btn-ghost btn-sm" aria-label={t("nav.familyView")}><Home size={18} aria-hidden /><span className="hidden sm:inline">{t("nav.familyView")}</span></Link>}
          <LanguageSwitcher />
        </div>
      </div>
    </header>
  );
}
