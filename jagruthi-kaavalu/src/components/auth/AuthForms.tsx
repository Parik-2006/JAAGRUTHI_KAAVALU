"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { AlertCircle, Check, Circle, Loader2 } from "lucide-react";
import { Field } from "@/components/ui/Field";
import { api } from "@/lib/client/api";
import { useErrorText } from "@/components/useErrorText";
import { emailSchema, nameSchema, passwordSchema } from "@/lib/schemas/forms";
import { createBrowserClient } from "@supabase/ssr";
import { safeNext } from "@/lib/safe-redirect";

const SUPABASE = process.env.NEXT_PUBLIC_AUTH_MODE === "supabase";

/** Google sign-in only exists when the app runs on Supabase Auth. In local authentication mode
 *  nothing is rendered, so there is never an inactive or misleading Google button. */
function GoogleSignIn({ next }: { next: string }) {
  const t = useTranslations("auth");
  if (!SUPABASE) return null;
  const go = async () => {
    const sb = createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
    await sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo: `${location.origin}/auth/callback?next=${encodeURIComponent(next)}` } });
  };
  return (
    <>
      <button type="button" onClick={go} className="btn btn-secondary w-full">
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden><path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.7Z"/><path fill="#34A853" d="M12 24c3.2 0 6-1.1 7.9-2.9l-3.9-3c-1 .7-2.4 1.2-4 1.2-3.1 0-5.7-2.1-6.6-4.9h-4v3.1A12 12 0 0 0 12 24Z"/><path fill="#FBBC05" d="M5.4 14.4a7.2 7.2 0 0 1 0-4.7V6.6h-4a12 12 0 0 0 0 10.9l4-3.1Z"/><path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.4 6.6l4 3.1C6.3 6.9 8.9 4.8 12 4.8Z"/></svg>
        {t("google")}
      </button>
      <div className="flex items-center gap-3 text-sm text-ink-2"><span className="h-px flex-1 bg-line" />{t("or")}<span className="h-px flex-1 bg-line" /></div>
    </>
  );
}

async function supabaseEmail(kind: "login" | "register", email: string, password: string, name?: string, locale?: string) {
  const sb = createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
  const r = kind === "login" ? await sb.auth.signInWithPassword({ email, password })
    : await sb.auth.signUp({ email, password, options: { data: { full_name: name, locale }, emailRedirectTo: `${location.origin}/auth/callback?next=/onboarding` } });
  if (r.error) throw Object.assign(new Error(r.error.message), { code: kind === "login" ? "INVALID_CREDENTIALS" : "default" });
}

export function AuthHeading({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="space-y-1 text-center">
      <h1 className="text-2xl font-bold">{title}</h1>
      {subtitle && <p className="muted">{subtitle}</p>}
    </div>
  );
}

function Submit({ busy, children }: { busy: boolean; children: React.ReactNode }) {
  return (
    <button type="submit" className="btn btn-primary btn-lg w-full" disabled={busy} aria-busy={busy}>
      {busy && <Loader2 size={20} className="animate-spin" aria-hidden />}{children}
    </button>
  );
}

export function LoginForm({ next = "/app", resetDone = false }: { next?: string; resetDone?: boolean }) {
  const t = useTranslations();
  const errText = useErrorText();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setBusy(true); setErr(null);
    try {
      if (SUPABASE) await supabaseEmail("login", String(fd.get("email")), String(fd.get("password")));
      else await api("/api/auth/login", { body: { email: fd.get("email"), password: fd.get("password") } });
// Full navigation after a session/membership change: one request, fresh root layout (locale,
      // preferences). Calling router.replace() and router.refresh() together started two concurrent
      // RSC requests; in dev the second aborted the first mid-stream ("frame.join is not a function").
      window.location.assign(safeNext(next));   // re-validated client-side as well
    } catch (x) { setErr((x as { code?: string }).code === "INVALID_CREDENTIALS" ? t("errors.INVALID_CREDENTIALS") : errText(x)); setBusy(false); }
  }
  return (
    <div className="space-y-5">
      <AuthHeading title={t("auth.loginTitle")} subtitle={t("auth.loginSubtitle")} />
      {resetDone && <p role="status" className="notice notice-ok"><Check size={18} className="shrink-0" aria-hidden />{t("auth.resetDone")}</p>}
      <GoogleSignIn next={next} />
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Field id="email" name="email" type="email" autoComplete="email" inputMode="email" required label={t("common.email")} />
        <div>
          <Field id="password" name="password" type="password" autoComplete="current-password" required label={t("common.password")} />
          <div className="mt-1.5 text-right"><Link href="/auth/forgot" className="link text-sm">{t("auth.forgot")}</Link></div>
        </div>
        {err && <p role="alert" className="notice notice-danger font-medium"><AlertCircle size={18} className="shrink-0" aria-hidden />{err}</p>}
        <Submit busy={busy}>{busy ? t("common.loading") : t("auth.login")}</Submit>
      </form>
      <p className="border-t border-line pt-4 text-center text-sm">
        <span className="muted">{t("auth.noAccount")}</span>{" "}
        <Link href={`/auth/register${next !== "/app" ? `?next=${encodeURIComponent(next)}` : ""}`} className="link">{t("auth.register")}</Link>
      </p>
    </div>
  );
}

/** Live checklist that mirrors passwordSchema (8+ characters, a letter, a number). */
function PasswordRules({ value }: { value: string }) {
  const t = useTranslations("auth");
  const rules = [["pwLength", value.length >= 8], ["pwLetter", /[A-Za-z]/.test(value)], ["pwNumber", /[0-9]/.test(value)]] as const;
  return (
    <div>
      <p className="sr-only">{t("pwRules")}</p>
      <ul className="grid gap-1 sm:grid-cols-3 sm:gap-2">
        {rules.map(([k, ok]) => (
          <li key={k} className={`flex items-center gap-1.5 text-sm ${ok ? "font-medium text-accent" : "text-ink-2"}`}>
            {ok ? <Check size={16} aria-hidden className="shrink-0" /> : <Circle size={14} aria-hidden className="shrink-0" />}{t(k)}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function RegisterForm({ next }: { next?: string }) {
  const t = useTranslations();
  const locale = useLocale();
  const errText = useErrorText();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [pw, setPw] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const v = { name: String(fd.get("name") ?? ""), email: String(fd.get("email") ?? ""), password: String(fd.get("password") ?? "") };
    const errs: Record<string, string> = {};
    if (!nameSchema.safeParse(v.name).success) errs.name = t("errors.nameRequired");
    if (!emailSchema.safeParse(v.email).success) errs.email = t("errors.emailInvalid");
    if (!passwordSchema.safeParse(v.password).success) errs.password = t("errors.passwordWeak");
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    try {
      if (SUPABASE) await supabaseEmail("register", v.email, v.password, v.name, locale);
      else await api("/api/auth/register", { body: { ...v, locale } });
      router.push(`/auth/check-email?email=${encodeURIComponent(v.email)}${next ? `&next=${encodeURIComponent(next)}` : ""}`);
    } catch (x) {
      // Registering an existing email deliberately succeeds silently (the owner is emailed instead),
      // so the form never reveals which addresses have accounts.
      toast.error(errText(x));
      setBusy(false);
    }
  }
  return (
    <div className="space-y-5">
      <AuthHeading title={t("auth.registerTitle")} subtitle={t("auth.registerSubtitle")} />
      <GoogleSignIn next={next ?? "/onboarding"} />
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Field id="name" name="name" autoComplete="name" required label={t("common.name")} error={errors.name} />
        <Field id="email" name="email" type="email" autoComplete="email" inputMode="email" required label={t("common.email")} error={errors.email} />
        <Field id="password" name="password" type="password" autoComplete="new-password" required label={t("common.password")}
          hint={<PasswordRules value={pw} />} error={errors.password} onChange={(e) => setPw(e.target.value)} />
        <Submit busy={busy}>{busy ? t("common.loading") : t("auth.register")}</Submit>
      </form>
      <p className="border-t border-line pt-4 text-center text-sm"><span className="muted">{t("auth.haveAccount")}</span> <Link href="/auth/login" className="link">{t("auth.login")}</Link></p>
    </div>
  );
}
