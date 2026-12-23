import { route } from "@/lib/server/api";
import { requireMember } from "@/lib/server/auth";
import { alertsList } from "@/lib/server/queries";
export const dynamic = "force-dynamic";
export const GET = route(undefined, async (_i, { req }) => alertsList(await requireMember(), Number(req.nextUrl.searchParams.get("limit") ?? 40)));
