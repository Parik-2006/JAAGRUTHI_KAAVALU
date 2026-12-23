"use client";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Languages } from "lucide-react";
import { api } from "@/lib/client/api";
import { LOCALES } from "@/i18n/config";

/** Per-person language: saved to the profile when signed in, and to a cookie so it works before login. */
export function LanguageSwitcher({ variant = "select" }: { variant?: "select" | "buttons" }) {
  const locale = useLocale();
  const t = useTranslations();
  const router = useRouter();
  const [pending, start] = useTransition();
  const set = (l: string) => start(async () => { await api("/api/me", { method: "PATCH", body: { locale: l } }).catch(() => {}); router.refresh(); });

  if (variant === "buttons") {
    return (
      <div role="radiogroup" aria-label={t("common.language")} className="segmented" aria-busy={pending}>
        {LOCALES.map((l) => (
          <button key={l} type="button" role="radio" aria-checked={locale === l} onClick={() => set(l)} disabled={pending} lang={l}
            className="text-base">{t(`lang.${l}`)}</button>
        ))}
      </div>
    );
  }
  return (
    <label className="relative inline-flex items-center text-sm">
      <Languages size={17} aria-hidden className="pointer-events-none absolute left-2.5 text-ink-2" />
      <span className="sr-only">{t("common.language")}</span>
      <select value={locale} onChange={(e) => set(e.target.value)} disabled={pending}
        className="min-h-11 cursor-pointer rounded-xl border border-line bg-bg-2 py-1 pl-8 pr-2 font-semibold text-ink shadow-[var(--shadow-sm)] hover:border-line-strong">
        {LOCALES.map((l) => <option key={l} value={l} lang={l}>{t(`lang.${l}`)}</option>)}
      </select>
    </label>
  );
}
