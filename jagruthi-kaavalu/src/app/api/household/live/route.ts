import { route } from "@/lib/server/api";
import { requireMember } from "@/lib/server/auth";
import { liveSnapshot } from "@/lib/server/live";

export const dynamic = "force-dynamic";

/** Live hardware dashboard: the household's physical device, its newest reading and the readings after
 *  the client's cursor (`?after=<reading id>`), all from the household's own data. */
export const GET = route(undefined, async (_i, { req }) => {
  const u = await requireMember();
  const raw = req.nextUrl.searchParams.get("after");
  const after = raw !== null && /^\d{1,18}$/.test(raw) ? Number(raw) : null;
  return liveSnapshot(u, after);
});
