import { route } from "@/lib/server/api";
import { requireMember } from "@/lib/server/auth";
import { incidentDetail } from "@/lib/server/services/incidents";

export const dynamic = "force-dynamic";
/** One incident of the caller's household with its RECORDED timeline (404 for any other household). */
export const GET = route<undefined, { id: string }>(undefined, async (_i, { params }) => incidentDetail(await requireMember(), params.id));
