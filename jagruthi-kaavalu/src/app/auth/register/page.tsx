import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChevronRight, Home, MailOpen } from "lucide-react";
import { RegisterForm, AuthHeading } from "@/components/auth/AuthForms";
import { safeNext as validNext } from "@/lib/safe-redirect";

export default async function Register({ searchParams }: { searchParams: Promise<{ path?: string; next?: string }> }) {
  const { path, next } = await searchParams;
  const t = await getTranslations("auth");
  // only invitation links may be carried through registration
  const checked = validNext(next, "");
  const safeNext = checked.startsWith("/invite/") ? checked : undefined;
  if (path === "new" || safeNext) return <RegisterForm next={safeNext} />;
  return (
    <div className="space-y-4">
      <AuthHeading title={t("chooseTitle")} />
      <Link href="/auth/register?path=new" className="card-link flex items-center gap-4 rounded-card border-2 border-accent/30 bg-accent-soft/50 p-4">
        <span className="icon-tile icon-tile-lg bg-accent text-white"><Home size={24} aria-hidden /></span>
        <span className="min-w-0 flex-1"><span className="block text-lg font-bold">{t("newHousehold")}</span><span className="muted block text-sm">{t("newHouseholdBody")}</span></span>
        <ChevronRight className="shrink-0 text-accent" aria-hidden />
      </Link>
      {/* Joining happens through the invitation link the household administrator sends; there is no join-by-code flow. */}
      <div className="flex items-start gap-4 rounded-card border border-line p-4">
        <span className="icon-tile icon-tile-lg bg-surface text-ink-2"><MailOpen size={24} aria-hidden /></span>
        <span className="min-w-0"><span className="block text-lg font-bold">{t("joinHousehold")}</span><span className="muted block text-sm">{t("joinHouseholdBody")}</span></span>
      </div>
      <p className="border-t border-line pt-4 text-center text-sm"><span className="muted">{t("haveAccount")}</span> <Link href="/auth/login" className="link">{t("login")}</Link></p>
    </div>
  );
}
