import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ArrowLeft } from "lucide-react";
import { requireHouseholdAdminPage } from "@/lib/server/auth";
import { familyData } from "@/lib/server/queries";
import { analyticsFromSearchParams, insightInput, type PageSearchParams } from "@/lib/server/analytics/page";
import { householdInsights } from "@/lib/domain/insights";
import { FitToWidth } from "@/components/analytics/FitToWidth";
import { PrintButton } from "@/components/analytics/PrintButton";
import { PrintReport, A4_SHEET_PX } from "@/components/analytics/PrintReport";
import { RangeErrorState } from "@/components/analytics/RangeErrorState";
import { HouseholdDataState, tenantProblem } from "@/components/household/HouseholdDataState";

export const metadata = { robots: { index: false } };

/** A4 print document of the household report. Same authorised data as /app/manage/reports (one
 *  call to the analytics service = one snapshot); only the presentation differs. */
export default async function PrintHouseholdReport({ searchParams }: { searchParams: PageSearchParams }) {
  const user = await requireHouseholdAdminPage();
  const sp = await searchParams;
  let fam: Awaited<ReturnType<typeof familyData>>, res: Awaited<ReturnType<typeof analyticsFromSearchParams>>;
  try { [fam, res] = await Promise.all([familyData(user as never), analyticsFromSearchParams(user, sp)]); }
  catch (e) {
    // Phase 5.1: database tenancy mode, the household's own database cannot be read: no report is produced
    const problem = tenantProblem(e);
    if (!problem) throw e;
    return <div className="mx-auto max-w-2xl p-4"><HouseholdDataState problem={problem} /></div>;
  }
  const t = await getTranslations("print");
  const back = new URLSearchParams(Object.entries(sp).filter(([k, v]) => ["range", "from", "to", "source"].includes(k) && typeof v === "string") as [string, string][]);
  if (!res.ok) return <div className="mx-auto max-w-xl p-4"><RangeErrorState code={res.error} /></div>;
  return (
    <div className="print-preview">
      <div className="print-toolbar print:hidden" role="region" aria-label={t("toolbar")}>
        <Link href={`/app/manage/reports?${back}`} className="btn btn-secondary btn-sm"><ArrowLeft size={16} aria-hidden />{t("back")}</Link>
        <PrintButton />
        <p className="muted basis-full text-xs">{t("previewHint")}</p>
      </div>
      <FitToWidth width={A4_SHEET_PX}>
        <PrintReport a={res.data} insights={householdInsights(insightInput(res.data, fam.invitations))} />
      </FitToWidth>
    </div>
  );
}
