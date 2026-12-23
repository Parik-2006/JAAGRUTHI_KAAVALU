import { route } from "@/lib/server/api";
import { requireMember } from "@/lib/server/auth";
import { householdReadiness } from "@/lib/server/services/incidents";

export const dynamic = "force-dynamic";
/** Household readiness counts (members, members with a registered push subscription, checklist and
 *  practice completion) and the caller's own progress keys. Counts only: no names or endpoints. */
export const GET = route(undefined, async () => householdReadiness(await requireMember()));
