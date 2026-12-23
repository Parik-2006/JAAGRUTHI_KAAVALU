import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireSystemAdmin } from "@/lib/server/auth";
import { sysAnalysis, sysReadings } from "@/lib/server/system";

export const dynamic = "force-dynamic";
export const GET = route(z.object({ deviceId: z.string().uuid(), minutes: z.coerce.number().int().min(1).max(10080).default(10), analysis: z.enum(["0", "1"]).default("0") }),
  async ({ deviceId, minutes, analysis }) => {
    const u = await requireSystemAdmin();
    return analysis === "1" ? sysAnalysis(u, deviceId, minutes) : sysReadings(u, deviceId, minutes, 240);
  });
