"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Copy, Mail } from "lucide-react";
import { toast } from "sonner";
import { Field } from "@/components/ui/Field";
import { api } from "@/lib/client/api";
import { useErrorText } from "@/components/useErrorText";
import { emailSchema } from "@/lib/schemas/forms";

type Result = { link: string; emailDelivered: boolean; channel: string; email: string };

export function InviteForm({ disabled = false }: { disabled?: boolean }) {
  const t = useTranslations();
  const err = useErrorText();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Result | null>(null);
  const [msg, setMsg] = useState<string | undefined>();
  return (
    <div className="space-y-3" data-tour="family-1">
      <form className="flex flex-col gap-2 sm:flex-row sm:items-end" noValidate onSubmit={async (e) => {
        e.preventDefault();
        const email = String(new FormData(e.currentTarget).get("email") ?? "");
        if (!emailSchema.safeParse(email).success) return setMsg(t("errors.emailInvalid"));
        setMsg(undefined); setBusy(true);
        try {
          const r = await api<Omit<Result, "email">>("/api/household/invitations", { body: { email } });
          setRes({ ...r, email }); (e.target as HTMLFormElement).reset(); router.refresh();
        } catch (x) { setMsg(err(x)); } finally { setBusy(false); }
      }}>
        <div className="flex-1"><Field id="invite-email" name="email" type="email" label={t("family.inviteEmail")} error={msg} disabled={disabled} /></div>
        <button className="btn btn-primary" disabled={busy || disabled}><Mail size={18} aria-hidden />{t("family.send")}</button>
      </form>
      {res && (
        <div role="status" className="fade-up rounded-2xl border border-accent/20 bg-accent-soft p-4 text-sm">
          <p className="font-semibold">{t("family.inviteCreated")}</p>
          <p className="mt-1">{t("family.shareLink", { email: res.email })}</p>
          <p className="muted mt-1">{res.channel === "local_outbox" ? t("family.emailLocal") : t("family.emailNotSent")}</p>
          <div className="mt-2 flex gap-2">
            <input readOnly value={res.link} className="input min-h-11 font-mono text-xs" aria-label={t("family.linkLabel")} onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="btn btn-secondary btn-icon" onClick={() => navigator.clipboard.writeText(res.link).then(() => toast.success(t("common.copied")))}>
              <Copy size={16} aria-hidden /><span className="sr-only">{t("common.copy")}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
