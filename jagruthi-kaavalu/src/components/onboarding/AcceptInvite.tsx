"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { api } from "@/lib/client/api";
import { useErrorText } from "@/components/useErrorText";

export function AcceptInvite({ token, emailMatches, verified }: { token: string; emailMatches: boolean; verified: boolean }) {
  const t = useTranslations();
  const err = useErrorText();
  const [busy, setBusy] = useState(false);
  if (!emailMatches) return <p role="alert" className="notice notice-danger text-left">{t("errors.INVITATION_EMAIL_MISMATCH")}</p>;
  if (!verified) return <p role="alert" className="notice notice-warn text-left">{t("errors.EMAIL_NOT_VERIFIED")}</p>;
  return (
    <button className="btn btn-primary btn-lg w-full" disabled={busy} onClick={async () => {
      setBusy(true);
      try { await api("/api/invitations/accept", { body: { token } }); toast.success(t("invite.joined")); window.location.assign("/app"); }
      catch (e) { toast.error(err(e)); setBusy(false); }
    }}>{t("invite.accept")}</button>
  );
}
