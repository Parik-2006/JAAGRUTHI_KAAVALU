import { route } from "@/lib/server/api";
import { requireSystemAdmin } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { reissuePairingCode } from "@/lib/server/services/devices";

export const POST = route<undefined, { id: string }>(undefined, async (_i, { params }) => {
  const u = await requireSystemAdmin();
  if (!/^[0-9a-f-]{36}$/.test(params.id)) throw new AppError("NOT_FOUND", 404);
  return reissuePairingCode(u.id, params.id);
});
