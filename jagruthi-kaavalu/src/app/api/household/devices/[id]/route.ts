import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireMember } from "@/lib/server/auth";
import { renameDevice, unpairDevice } from "@/lib/server/services/households";

export const PATCH = route<z.ZodObject<{ name: z.ZodString }>, { id: string }>(z.object({ name: z.string().trim().min(1).max(40) }), async ({ name }, { params }) => {
  await renameDevice(await requireMember(true), params.id, name);
  return { ok: true };
});
export const DELETE = route<undefined, { id: string }>(undefined, async (_i, { params }) => {
  await unpairDevice(await requireMember(true), params.id);
  return { ok: true };
});
