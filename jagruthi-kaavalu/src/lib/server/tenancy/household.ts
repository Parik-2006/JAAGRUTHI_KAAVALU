import "server-only";
/* The single seam between household features and the storage architecture (Phase 4.5).
 *
 *   TENANCY_MODE=shared    -> exactly the Phase 4 behaviour: asUser() / asService() on the shared database.
 *   TENANCY_MODE=database  -> the tenant router: the caller's household database, verified context.
 *
 * Household features call householdTx / householdServiceTx instead of asUser / asService for
 * household-owned data. The mode is read once per call from configuration; an invalid mode throws (no
 * silent fallback), and the database-mode path never falls back to the shared database. */
import type postgres from "postgres";
import { asService, asUser, type Tx } from "../db";
import { tenancyMode } from "./config";
import { AppError } from "../errors";
import { tenantServiceTx, tenantUserTx } from "./router";

export type HouseholdTx = Tx;

export const databaseTenancy = () => tenancyMode() === "database";

/* The process's configured mode (TENANCY_MODE) must equal the control plane's recorded mode
 * (tenancy_settings.mode). A mismatch fails closed for household data: database mode against a control
 * plane still in shared mode would find no tenants; shared mode against a control plane in database mode
 * would write household data into the shared database while household databases are being provisioned.
 * Checked on first use and re-checked at most every 30 s per process. */
let modeCheck: { at: number; p: Promise<void> } | null = null;
export function assertTenancyModeConsistent(): Promise<void> {
  const now = Date.now();
  if (modeCheck && now - modeCheck.at < 30_000) return modeCheck.p;
  const configured = tenancyMode();
  const p = (async () => {
    const [r] = await asService((tx) => tx`select case when to_regclass('public.tenancy_settings') is null then null
      else (select mode from public.tenancy_settings limit 1) end as mode`);
    const recorded = (r?.mode as string | null) ?? "shared";   // before migration 0014: shared
    if (recorded !== configured) throw new AppError("TENANCY_MODE_MISMATCH", 503);
  })();
  modeCheck = { at: now, p };
  p.catch(() => { if (modeCheck?.p === p) modeCheck = null; });   // a failed check is retried next time
  return p;
}
/** Test hook: forget the cached result. */
export const resetTenancyModeCheck = () => { modeCheck = null; };

/** Household-owned data of the signed-in member's own household (RLS-scoped in both modes). */
export function householdTx<T>(user: { id: string; membership: { householdId: string } }, fn: (tx: HouseholdTx) => Promise<T>, opts: { adminOnly?: boolean } = {}): Promise<T> {
  return assertTenancyModeConsistent().then(() => databaseTenancy()
    ? tenantUserTx(user.id, user.membership.householdId, (tx) => fn(tx as postgres.TransactionSql), opts)
    : asUser(user.id, fn));
}

/** Server work on one household's data without a person (device ingestion, notification logs). In shared
 *  mode this is asService (jk_service on the shared database), as before. */
export function householdServiceTx<T>(householdId: string, fn: (tx: HouseholdTx) => Promise<T>, actor: { sub?: string } = {}): Promise<T> {
  return assertTenancyModeConsistent().then(() => databaseTenancy()
    ? tenantServiceTx(householdId, (tx) => fn(tx as postgres.TransactionSql), actor)
    : asService(fn));
}
