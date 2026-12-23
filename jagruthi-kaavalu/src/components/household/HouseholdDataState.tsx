import { getTranslations } from "next-intl/server";
import { AlertTriangle, Phone, RefreshCw } from "lucide-react";
import { AutoRefresh } from "@/components/household/AutoRefresh";

export type TenantProblem = "preparing" | "upgrade" | "unavailable" | "revoked";

/** Maps a household-database (tenancy) error code to what the person is told; null for any other error. */
export function tenantProblem(e: unknown): TenantProblem | null {
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code !== "string" || !/^TENAN(T|CY)_/.test(code)) return null;
  if (code === "TENANT_NOT_READY") return "preparing";
  if (code === "TENANT_UPGRADE_REQUIRED") return "upgrade";
  return "unavailable";
}

/** Phase 5.2, household layout only (it never asks for admin-only access): the tenant router's FORBIDDEN /
 *  NOT_IN_HOUSEHOLD there means the membership ended while the page was loading. */
export function householdLayoutProblem(e: unknown): TenantProblem | null {
  const code = (e as { code?: unknown } | null)?.code;
  return code === "FORBIDDEN" || code === "NOT_IN_HOUSEHOLD" ? "revoked" : tenantProblem(e);
}

/** Phase 5.1: shown in place of household pages when the household's own database cannot be used
 *  (database tenancy mode). It never shows a monitoring status, never falls back to other data, and keeps
 *  the emergency guidance one tap away. "preparing" refreshes itself until the database is ready. */
export async function HouseholdDataState({ problem }: { problem: TenantProblem }) {
  const t = await getTranslations();
  // Phase 5.2: "revoked" = the membership ended while this page was loading (only the household layout uses it)
  const title = problem === "unavailable" ? t("status.tenant_unavailable.title") : problem === "revoked" ? t("status.access_revoked.title") : t(`p51.tenant.${problem}.title`);
  const body = problem === "unavailable" ? t("status.tenant_unavailable.body") : problem === "revoked" ? t("status.access_revoked.body") : t(`p51.tenant.${problem}.body`);
  return (
    <section className="card space-y-4 p-5" data-tenant-problem={problem} aria-labelledby="tenant-state-title">
      <div className="flex items-start gap-3">
        <span aria-hidden className="icon-tile h-10 w-10 shrink-0 bg-warn-soft text-warn"><AlertTriangle size={20} /></span>
        <div>
          <h1 id="tenant-state-title" className="text-xl font-bold">{title}</h1>
          <p className="mt-1">{body}</p>
          <p className="muted mt-2 text-sm">{t("p51.tenant.noStatus")}</p>
        </div>
      </div>
      <div className="notice notice-danger space-y-2">
        <p className="font-semibold">{t("p5.em.leaveFirst")}</p>
        <a href="tel:1906" className="btn btn-danger w-full sm:w-auto"><Phone size={18} aria-hidden /> {t("p5.em.call")}</a>
        <p className="text-sm" data-call-note>{t("p5.em.callNote")}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {problem === "revoked"
          ? <a href="/onboarding" className="btn btn-secondary">{t("common.continue")}</a>
          : <a href="" className="btn btn-secondary"><RefreshCw size={18} aria-hidden /> {t("common.retry")}</a>}
        <a href="/offline" className="btn btn-ghost">{t("p5.help.offlineGuideTitle")}</a>
      </div>
      {problem === "preparing" && <AutoRefresh seconds={5} label={t("p51.tenant.autoRefresh")} />}
    </section>
  );
}
