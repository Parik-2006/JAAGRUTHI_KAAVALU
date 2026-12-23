import { route } from "@/lib/server/api";
import { requireMember } from "@/lib/server/auth";
import { acknowledgeAlert } from "@/lib/server/services/households";

export const POST = route<undefined, { id: string }>(undefined, async (_i, { params }) => {
  await acknowledgeAlert(await requireMember(), params.id);
  return { ok: true };
});
