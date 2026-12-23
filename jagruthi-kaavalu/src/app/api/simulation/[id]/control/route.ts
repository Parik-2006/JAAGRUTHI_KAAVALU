import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { controlSimulation } from "@/lib/server/services/simulation";

const schema = z.object({ action: z.enum(["pause", "resume", "stop", "reset", "speed"]), speed: z.number().min(0.5).max(20).optional() });
export const POST = route<typeof schema, { id: string }>(schema, async ({ action, speed }, { params }) => {
  await controlSimulation(await requireUser(), params.id, action === "speed" ? "resume" : action, speed);
  return { ok: true };
});
