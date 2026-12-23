"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { Field } from "@/components/ui/Field";
import { api } from "@/lib/client/api";
import { useErrorText } from "@/components/useErrorText";
import { passwordSchema } from "@/lib/schemas/forms";

export function VerifyClient({ token }: { token: string }) {
  const t = useTranslations("auth");
  const router = useRouter();
  const [state, setState] = useState<"busy" | "ok" | "fail">("busy");
  const ran = useRef(false);
  useEffect(() => {
    if (ran.current) return; ran.current = true;
    api("/api/auth/verify", { body: { token } }).then(() => { setState("ok"); setTimeout(() => window.location.assign("/onboarding"), 1200); }, () => setState("fail"));
  }, [token, router]);
  return (
    <div className="space-y-4 text-center" aria-live="polite">
      <span className={`icon-tile mx-auto h-16 w-16 rounded-2xl ${state === "fail" ? "bg-danger-soft text-danger" : ""}`}>
        {state === "ok" ? <CheckCircle2 size={34} aria-hidden /> : state === "fail" ? <XCircle size={34} aria-hidden /> : <Loader2 size={30} className="animate-spin" aria-hidden />}
      </span>
      <h1 className="text-2xl font-bold">{state === "ok" ? t("verified") : state === "fail" ? t("verifyFailed") : t("verifyTitle")}</h1>
      {state === "busy" && <p className="muted">{t("verifyingBody")}</p>}
      {state === "fail" && <Link href="/auth/login" className="btn btn-secondary w-full">{t("login")}</Link>}
    </div>
  );
}

export function ForgotForm() {
  const t = useTranslations();
  const err = useErrorText();
  const [sent, setSent] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="space-y-4">
      <div className="space-y-1 text-center"><h1 className="text-2xl font-bold">{t("auth.forgotTitle")}</h1>
      <p className="muted">{t("auth.forgotBody")}</p></div>
      {sent ? <p role="status" className="notice notice-ok"><CheckCircle2 size={18} className="shrink-0" aria-hidden />{t("auth.resetSent")}</p> : (
        <form className="space-y-4" onSubmit={async (e) => {
          e.preventDefault();
          try { await api("/api/auth/forgot", { body: { email: new FormData(e.currentTarget).get("email") } }); setSent(true); } catch (x) { setMsg(err(x)); }
        }}>
          <Field id="email" name="email" type="email" autoComplete="email" required label={t("common.email")} error={msg ?? undefined} />
          <button className="btn btn-primary btn-lg w-full">{t("auth.sendReset")}</button>
        </form>
      )}
      <Link href="/auth/login" className="btn btn-ghost w-full">{t("common.back")}</Link>
    </div>
  );
}

export function ResetForm({ token }: { token: string }) {
  const t = useTranslations();
  const err = useErrorText();
  const router = useRouter();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="space-y-4">
      <h1 className="text-center text-2xl font-bold">{t("auth.resetTitle")}</h1>
      <form className="space-y-4" onSubmit={async (e) => {
        e.preventDefault();
        const password = String(new FormData(e.currentTarget).get("password"));
        if (!passwordSchema.safeParse(password).success) return setMsg(t("errors.passwordWeak"));
        try { await api("/api/auth/reset", { body: { token, password } }); router.replace("/auth/login?reset=1"); } catch (x) { setMsg(err(x)); }
      }}>
        <Field id="password" name="password" type="password" autoComplete="new-password" required label={t("auth.newPassword")} hint={t("auth.passwordHint")} error={msg ?? undefined} />
        <button className="btn btn-primary btn-lg w-full">{t("common.save")}</button>
      </form>
    </div>
  );
}
