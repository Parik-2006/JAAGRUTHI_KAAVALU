import { getTranslations } from "next-intl/server";
import { FlaskConical } from "lucide-react";

/** Persistent label for demonstration households (households.is_demonstration): their telemetry
 *  is synthetic and must never be read as real household monitoring. Shown on every household
 *  page and in printed reports. */
export async function DemoBanner({ compact = false }: { compact?: boolean }) {
  const t = await getTranslations("demo");
  return (
    <p role="note" data-demo-banner className={`flex items-start justify-center gap-2 border-b border-info/30 bg-info-soft px-4 py-2 text-center text-sm font-semibold text-info ${compact ? "rounded-xl border" : ""}`}>
      <FlaskConical size={16} className="mt-0.5 shrink-0" aria-hidden />
      <span>{t("banner")}</span>
    </p>
  );
}
