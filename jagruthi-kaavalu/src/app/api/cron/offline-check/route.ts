import { route } from "@/lib/server/api";
import { AppError } from "@/lib/server/errors";
import { safeEqual } from "@/lib/server/crypto";
import { sweepOffline } from "@/lib/server/services/devices";
import { processPushRetries } from "@/lib/server/services/notifications";

/** Optional free scheduler hook (e.g. a GitHub Actions cron) that opens DEVICE_OFFLINE alerts and,
 *  since Phase 5, processes due Web Push retries (bounded). */
export const GET = route(undefined, async (_i, { req }) => {
  const secret = process.env.CRON_SECRET;
  const got = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  if (!secret || !safeEqual(got, secret)) throw new AppError("FORBIDDEN", 403);
  const opened = await sweepOffline();
  return { opened, pushRetries: await processPushRetries() };
});
