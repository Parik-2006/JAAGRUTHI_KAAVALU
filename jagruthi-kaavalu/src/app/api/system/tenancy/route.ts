import { route } from "@/lib/server/api";
import { requireSystemAdmin } from "@/lib/server/auth";
import { tenancyInfrastructure } from "@/lib/server/platform";

/** Household-database infrastructure for the system administrator: states, freshness, storage and pool
 *  counters with household references only (no database names, logins, credentials or connection strings). */
export const GET = route(undefined, async () => {
  const u = await requireSystemAdmin();
  return tenancyInfrastructure(u);
});
