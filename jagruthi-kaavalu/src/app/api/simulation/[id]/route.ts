import { z } from "zod";
import { route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { sessionSnapshot } from "@/lib/server/services/simulation";

export const dynamic = "force-dynamic";
export const GET = route<z.ZodObject<{ since: z.ZodDefault<z.ZodCoercedNumber> }>, { id: string }>(
  z.object({ since: z.coerce.number().int().min(0).default(0) }),
  async ({ since }, { params }) => sessionSnapshot(await requireUser(), params.id, since));
