import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireSystemAdmin } from "@/lib/server/auth";
import { provisionDevice } from "@/lib/server/services/devices";
import { sysDevices } from "@/lib/server/system";

export const dynamic = "force-dynamic";
export const GET = route(undefined, async () => sysDevices(await requireSystemAdmin()));
export const POST = route(z.object({ name: z.string().trim().min(1).max(40) }), async ({ name }) => provisionDevice((await requireSystemAdmin()).id, name));
