import { route } from "@/lib/server/api";
import { requireMember } from "@/lib/server/auth";
import { leaveHousehold } from "@/lib/server/services/households";

export const POST = route(undefined, async () => { await leaveHousehold(await requireMember()); return { ok: true }; });
