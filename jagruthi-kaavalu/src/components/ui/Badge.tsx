import type { ReactNode } from "react";

export const TONE_BADGE = {
  ok: "bg-accent-soft text-accent-strong", warn: "bg-warn-soft text-warn", danger: "bg-danger-soft text-danger",
  info: "bg-info-soft text-info", muted: "bg-surface text-ink-2", gold: "bg-gold-soft text-gold-text",
} as const;
export type BadgeTone = keyof typeof TONE_BADGE;

/** Small status label. Pass `dot` for a leading status dot; the text always carries the meaning. */
export function Badge({ tone = "muted", children, className = "", dot = false }: { tone?: BadgeTone; children: ReactNode; className?: string; dot?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold leading-5 ${TONE_BADGE[tone]} ${className}`}>
      {dot && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden />}
      {children}
    </span>
  );
}
