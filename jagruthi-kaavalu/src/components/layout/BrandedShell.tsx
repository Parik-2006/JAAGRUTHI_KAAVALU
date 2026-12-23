import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { AppBrand } from "@/components/branding/AppBrand";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";

/** Frame for signed-in screens outside the main app (onboarding, invitations): compact brand
 *  header with the language selector, and a single readable column. */
export async function BrandedShell({ children, context }: { children: ReactNode; context?: string }) {
  const t = await getTranslations("meta");
  return (
    <div className="min-h-dvh" style={{ paddingBottom: "var(--safe-bottom)" }}>
      <header className="app-header">
        <div className="mx-auto flex max-w-lg items-center justify-between gap-3 px-4 py-2">
          <AppBrand href="/" name={t("name")} context={context} />
          <LanguageSwitcher />
        </div>
      </header>
      <main id="main" className="mx-auto max-w-lg px-4 pb-12 pt-6 sm:px-5">{children}</main>
    </div>
  );
}
