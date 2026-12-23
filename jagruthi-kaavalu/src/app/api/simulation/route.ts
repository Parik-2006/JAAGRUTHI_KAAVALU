import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { getOrCreateLabDevice, startSimulation } from "@/lib/server/services/simulation";
import { asService } from "@/lib/server/db";
import { AppError } from "@/lib/server/errors";

const replayRow = z.object({ mq6: z.number().int().min(0).max(4095).nullable(), mq2: z.number().int().min(0).max(4095).nullable(),
  temperature: z.number().min(-40).max(85).nullable(), humidity: z.number().min(0).max(100).nullable(), ir: z.boolean() });

export const POST = route(z.object({
  deviceId: z.string().uuid().optional(),
  scenario: z.string().max(40),
  seed: z.number().int().min(0).max(1_000_000).optional(),
  speed: z.number().min(0.5).max(20).optional(),
  mode: z.enum(["synthetic", "replay", "practice"]),
  replay: z.array(replayRow).max(5000).optional(),
  replaySource: z.string().max(120).optional(),
}), async (input) => {
  const u = await requireUser();
  let deviceId = input.deviceId;
  if (!deviceId) {
    if (input.mode === "practice") {
      if (!u.membership) throw new AppError("NOT_IN_HOUSEHOLD", 404);
      const [d] = await asService((tx) => tx`select id from public.devices where household_id = ${u.membership!.householdId} and kind = 'virtual' and state = 'active'`);
      if (!d) throw new AppError("NO_VIRTUAL_DEVICE", 404);
      deviceId = d.id as string;
    } else deviceId = await getOrCreateLabDevice(u);
  }
  return { id: await startSimulation(u, { ...input, deviceId: deviceId! }) };
});
