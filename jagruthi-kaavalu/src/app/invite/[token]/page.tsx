import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { MailOpen } from "lucide-react";
import { getCurrentUser } from "@/lib/server/auth";
import { previewInvitation } from "@/lib/server/services/households";
import { AcceptInvite } from "@/components/onboarding/AcceptInvite";
import { BrandedShell } from "@/components/layout/BrandedShell";

export const dynamic = "force-dynamic";

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const t = await getTranslations();
  const user = await getCurrentUser().catch(() => null);
  const inv = /^[A-Za-z0-9_-]{20,100}$/.test(token) ? await previewInvitation(user, token).catch(() => null) : null;
  const next = `/invite/${token}`;
  return (
    <BrandedShell>
      <div className="card fade-up space-y-4 p-6 text-center">
        <span className="icon-tile mx-auto h-16 w-16 rounded-2xl"><MailOpen size={32} aria-hidden /></span>
        {!inv ? <p className="font-semibold">{t("errors.INVITATION_NOT_FOUND")}</p>
          : inv.status !== "pending" ? <p className="font-semibold">{inv.status === "expired" ? t("errors.INVITATION_EXPIRED") : t("errors.INVITATION_NOT_PENDING")}</p>
          : (
            <>
              <h1 className="text-2xl font-bold">{t("invite.title")}</h1>
              <p>{t("invite.body", { household: inv.householdName })}</p>
              <p className="muted text-sm">{t("invite.for", { email: inv.email })}</p>
              {user ? <AcceptInvite token={token} emailMatches={user.email.toLowerCase() === inv.email.toLowerCase()} verified={user.emailVerified} />
                : (
                  <div className="space-y-2">
                    <p className="muted text-sm">{t("invite.loginFirst", { email: inv.email })}</p>
                    <Link href={`/auth/login?next=${encodeURIComponent(next)}`} className="btn btn-primary w-full">{t("auth.login")}</Link>
                    <Link href={`/auth/register?next=${encodeURIComponent(next)}`} className="btn btn-secondary w-full">{t("auth.register")}</Link>
                  </div>
                )}
            </>
          )}
      </div>
    </BrandedShell>
  );
}
