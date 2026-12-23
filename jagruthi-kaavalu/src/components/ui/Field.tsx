"use client";
import { useState, type InputHTMLAttributes, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { AlertCircle, Eye, EyeOff } from "lucide-react";

type Props = InputHTMLAttributes<HTMLInputElement> & { label: string; error?: string; hint?: ReactNode; id: string };

/** Labelled input with hint and error text wired to aria-describedby. Password inputs get an
 *  accessible show/hide toggle. */
export function Field({ label, error, hint, id, type, className, ...rest }: Props) {
  const t = useTranslations("common");
  const [shown, setShown] = useState(false);
  const isPw = type === "password";
  const describedBy = [error ? `${id}-err` : null, hint ? `${id}-hint` : null].filter(Boolean).join(" ") || undefined;
  return (
    <div>
      <label htmlFor={id} className="label">{label}</label>
      <div className="relative">
        <input id={id} type={isPw && shown ? "text" : type} className={`${className ?? "input"} ${isPw ? "pr-14" : ""}`}
          aria-invalid={!!error} aria-describedby={describedBy} {...rest} />
        {isPw && (
          <button type="button" onClick={() => setShown((s) => !s)} aria-pressed={shown} aria-controls={id}
            aria-label={shown ? t("hidePassword") : t("showPassword")}
            className="btn-icon absolute right-1 top-1/2 inline-flex -translate-y-1/2 items-center justify-center rounded-xl text-ink-2 hover:bg-surface hover:text-ink">
            {shown ? <EyeOff size={20} aria-hidden /> : <Eye size={20} aria-hidden />}
          </button>
        )}
      </div>
      {hint && <div id={`${id}-hint`} className="muted mt-1.5 text-sm">{hint}</div>}
      {error && <p id={`${id}-err`} role="alert" className="mt-1.5 flex items-start gap-1.5 text-sm font-medium text-danger"><AlertCircle size={16} className="mt-0.5 shrink-0" aria-hidden />{error}</p>}
    </div>
  );
}
