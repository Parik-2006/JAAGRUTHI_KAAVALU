import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChevronLeft } from "lucide-react";
import { BrandLogo } from "@/components/branding/BrandLogo";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";

/** Shared frame for login, registration, verification and password screens:
 *  prominent original logo, one focused card, language always reachable. */
export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const t = await getTranslations();
  return (
    <div className="flex min-h-dvh flex-col" style={{ paddingTop: "var(--safe-top)", paddingBottom: "var(--safe-bottom)" }}>
      <div className="mx-auto flex w-full max-w-md items-center justify-between px-4 pt-3">
        <Link href="/" className="btn btn-ghost btn-sm -ml-2 text-ink-2"><ChevronLeft size={18} aria-hidden />{t("common.back")}</Link>
        <LanguageSwitcher />
      </div>
      <main id="main" className="mx-auto w-full max-w-md flex-1 px-4 pb-10 sm:px-5">
        <div className="fade-up flex justify-center pt-1">
          <Link href="/" aria-label={t("meta.name")} className="rounded-3xl"><BrandLogo size={124} priority decorative /></Link>
        </div>
        <div className="card fade-up mt-4 p-5 sm:p-7" style={{ animationDelay: "60ms" }}>{children}</div>
        <p className="muted mt-6 text-center text-xs">{t("meta.prototype")}</p>
      </main>
    </div>
  );
}
