import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireSystemAdmin } from "@/lib/server/auth";
import { rotateDeviceSecret } from "@/lib/server/services/devices";

/** New device secret, returned once (no-store response). A paired device needs confirmPaired. */
export const POST = route<z.ZodType<{ confirmPaired?: boolean } | null>, { id: string }>(
  z.object({ confirmPaired: z.boolean().optional() }).nullable(),
  async (input, { params }) => {
    const u = await requireSystemAdmin();
    if (!/^[0-9a-f-]{36}$/.test(params.id)) return { secret: null };
    return { secret: await rotateDeviceSecret(u.id, params.id, !!input?.confirmPaired) };
  });
