import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { CalendarX } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";
import type { RangeError } from "@/lib/domain/analytics";

/** Shown when ?range/from/to is not a valid reporting period: explain, never substitute silently. */
export async function RangeErrorState({ code }: { code: RangeError }) {
  const t = await getTranslations("an");
  return (
    <div className="space-y-3">
      <EmptyState inline icon={<CalendarX size={20} aria-hidden />} title={t("rangeErrorTitle")} body={t(`rangeError_${code}`)} />
      <Link href="?range=7d" className="btn btn-primary btn-sm">{t("resetPeriod")}</Link>
    </div>
  );
}
