import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { tickSimulation } from "@/lib/server/services/simulation";
import { rateLimit } from "@/lib/server/ratelimit";

export const POST = route<z.ZodObject<{ steps: z.ZodNumber }>, { id: string }>(z.object({ steps: z.number().int().min(1).max(20) }), async ({ steps }, { params }) => {
  const u = await requireUser();
  await rateLimit(`tick:${u.id}`, 240, 60);
  return tickSimulation(u, params.id, steps);
});
