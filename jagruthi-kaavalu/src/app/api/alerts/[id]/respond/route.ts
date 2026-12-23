import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireMember } from "@/lib/server/auth";
import { recordResponse } from "@/lib/server/services/incidents";
import { rateLimit } from "@/lib/server/ratelimit";

/** Family coordination: "I have seen this", or a SELF-REPORTED status ("outside / away from the affected
 *  area", "needs assistance"). Membership and the incident's household are re-checked in the database;
 *  a resolved incident refuses new responses (409 INCIDENT_NOT_ACTIVE). Nothing here contacts anyone. */
const body = z.object({ status: z.enum(["acknowledged", "outside", "needs_assistance"]) }).strict();
export const POST = route<typeof body, { id: string }>(body,
  async ({ status }, { params }) => {
    const u = await requireMember();
    await rateLimit(`respond:${u.id}`, 30, 60);
    return recordResponse(u, params.id, status);
  });
