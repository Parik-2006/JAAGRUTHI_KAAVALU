"use client";
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { KeyRound, Loader2, LogOut, ShieldCheck } from "lucide-react";
import { api } from "@/lib/client/api";
import { useErrorText } from "@/components/useErrorText";
import { Dialog } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { passwordSchema } from "@/lib/schemas/forms";

/** Account security (local authentication): change password, see how many other devices are
 *  signed in, sign them out. No session identifiers are ever shown. */
export function SecuritySettings() {
  const t = useTranslations();
  const err = useErrorText();
  const [others, setOthers] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [errors, setErrors] = useState<{ current?: string; next?: string }>({});
  const load = () => api<{ others: number | null }>("/api/auth/sessions").then((r) => setOthers(r.others), () => setOthers(null));
  useEffect(() => { void load(); }, []);

  return (
    <section className="card space-y-3 p-4 sm:p-5" aria-labelledby="sec-h">
      <h2 id="sec-h" className="section-title flex items-center gap-2"><ShieldCheck size={20} className="text-accent" aria-hidden />{t("profile.security")}</h2>
      <button className="btn btn-secondary w-full justify-start" onClick={() => setOpen(true)} aria-haspopup="dialog"><KeyRound size={18} aria-hidden />{t("profile.changePassword")}</button>
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-3">
        <p className="min-w-0 flex-1 text-sm" aria-live="polite">{others === null ? "" : t("profile.otherSessions", { count: others })}</p>
        <button className="btn btn-secondary btn-sm" disabled={busy === "others" || others === 0} onClick={async () => {
          setBusy("others");
          try { const r = await api<{ revoked: number | null }>("/api/auth/sessions", { method: "DELETE" }); toast.success(t("profile.signedOutOthers", { count: r.revoked ?? 0 })); await load(); }
          catch (e) { toast.error(err(e)); } finally { setBusy(null); }
        }}>
          {busy === "others" ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <LogOut size={16} aria-hidden />}{t("profile.signOutOthers")}
        </button>
      </div>
      <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setErrors({}); }} title={t("profile.changePassword")} closeLabel={t("common.cancel")}>
        <form className="space-y-4" noValidate onSubmit={async (e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const current = String(fd.get("current") ?? ""), next = String(fd.get("next") ?? "");
          if (!passwordSchema.safeParse(next).success) return setErrors({ next: t("errors.passwordWeak") });
          setBusy("pw"); setErrors({});
          try { await api("/api/auth/password", { body: { current, next } }); toast.success(t("profile.passwordChanged")); setOpen(false); await load(); }
          catch (x) {
            const text = err(x);
            if ((x as { code?: string }).code === "INVALID_CREDENTIALS") setErrors({ current: text }); else setErrors({ next: text });
          } finally { setBusy(null); }
        }}>
          <Field id="pw-current" name="current" type="password" autoComplete="current-password" required label={t("profile.currentPassword")} error={errors.current} />
          <Field id="pw-next" name="next" type="password" autoComplete="new-password" required label={t("auth.newPassword")} hint={t("auth.passwordHint")} error={errors.next} />
          <button className="btn btn-primary w-full" disabled={busy === "pw"}>{busy === "pw" && <Loader2 size={18} className="animate-spin" aria-hidden />}{t("common.save")}</button>
        </form>
      </Dialog>
    </section>
  );
}
