import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Inbox, MailCheck } from "lucide-react";
import { ResendButton } from "@/components/auth/ResendButton";
import { getCurrentUser } from "@/lib/server/auth";

export default async function CheckEmail({ searchParams }: { searchParams: Promise<{ email?: string }> }) {
  const t = await getTranslations("auth");
  const { email } = await searchParams;
  const user = await getCurrentUser().catch(() => null);
  const shown = email ?? user?.email ?? "";
  const local = process.env.AUTH_MODE !== "supabase";
  const mailbox = local && process.env.LOCAL_MAILBOX === "1";
  const unverified = !!user && !user.emailVerified;
  return (
    <div className="space-y-5 text-center">
      <span className="icon-tile mx-auto h-16 w-16 rounded-2xl"><MailCheck size={32} aria-hidden /></span>
      <div className="space-y-1.5">
        <h1 className="text-2xl font-bold">{unverified ? t("notVerifiedTitle") : t("checkEmailTitle")}</h1>
        {/* In local mode nothing leaves this computer, so never claim an internet email was sent. */}
        <p className="muted break-words">{local ? t("checkEmailBodyLocal", { email: shown }) : t("checkEmailBody", { email: shown })}</p>
        {unverified && <p className="muted text-sm">{t("notVerifiedBody")}</p>}
      </div>
      {mailbox && (
        <div className="notice notice-info text-left">
          <Inbox size={18} className="mt-0.5 shrink-0" aria-hidden />
          <span>{t("localMailboxNote")} <Link className="font-semibold underline underline-offset-2" href="/dev/mailbox">{t("openMailbox")}</Link></span>
        </div>
      )}
      <div className="space-y-2">
        {unverified && <ResendButton />}
        <Link href="/auth/login" className="btn btn-secondary w-full">{t("login")}</Link>
      </div>
    </div>
  );
}
