import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { setCustomInput } from "@/lib/server/services/simulation";

const schema = z.object({ custom: z.object({
  mq6: z.number().int().min(0).max(4095).optional(), mq2: z.number().int().min(0).max(4095).optional(),
  temperature: z.number().min(-40).max(85).optional(), humidity: z.number().min(0).max(100).optional(), ir: z.boolean().optional(),
}).strict().nullable() });
export const POST = route<typeof schema, { id: string }>(schema, async ({ custom }, { params }) => {
  await setCustomInput(await requireUser(), params.id, custom);
  return { ok: true };
});
