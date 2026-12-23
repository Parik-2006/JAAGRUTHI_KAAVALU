import "server-only";
import { asService } from "./db";
import { AppError } from "./errors";
import { sha256 } from "./crypto";

/* Fixed-window limiter stored in Postgres (works across serverless instances; no Redis).
 * Increments are a single atomic INSERT ... ON CONFLICT, so concurrent requests cannot race
 * past the limit. Storage is bounded: old windows are deleted opportunistically here and by
 * public.purge_old_readings().
 *
 * Client source: X-Forwarded-For is only trusted when TRUST_PROXY=1 (set it only behind a
 * proxy that overwrites the header, e.g. Vercel). Otherwise every request shares the source
 * key "direct", whose limits are scaled up so one client cannot lock everyone out; the
 * per-account limits below do the real work against brute force. */

const windowStart = (seconds: number) => Math.floor(Date.now() / 1000 / seconds) * seconds;

function rateLimitedError(windowSeconds: number) {
  const retryAfter = windowStart(windowSeconds) + windowSeconds - Math.floor(Date.now() / 1000);
  return new AppError("RATE_LIMITED", 429, undefined, Math.max(1, retryAfter));
}

async function cleanupSometimes() {
  if (Math.random() < 0.01) await asService((tx) => tx`delete from public.rate_limits where window_start < now() - interval '1 day'`).catch(() => {});
}

/** Counts this request and throws RATE_LIMITED once the bucket exceeds `limit` in the window. */
export async function rateLimit(bucket: string, limit: number, windowSeconds: number) {
  const [row] = await asService((tx) => tx`
    insert into public.rate_limits (bucket, window_start, hits)
    values (${bucket}, to_timestamp(${windowStart(windowSeconds)}), 1)
    on conflict (bucket, window_start) do update set hits = rate_limits.hits + 1
    returning hits`);
  await cleanupSometimes();
  if (Number(row?.hits ?? 0) > limit) throw rateLimitedError(windowSeconds);
}

/** Throws if the bucket already reached `limit` (does not count this request). */
export async function rateLimitCheck(bucket: string, limit: number, windowSeconds: number) {
  const [row] = await asService((tx) => tx`select hits from public.rate_limits where bucket = ${bucket} and window_start = to_timestamp(${windowStart(windowSeconds)})`);
  if (Number(row?.hits ?? 0) >= limit) throw rateLimitedError(windowSeconds);
}

/** Counts a failure without throwing (pair with rateLimitCheck). */
export async function rateLimitRecord(bucket: string, windowSeconds: number) {
  await asService((tx) => tx`insert into public.rate_limits (bucket, window_start, hits) values (${bucket}, to_timestamp(${windowStart(windowSeconds)}), 1)
    on conflict (bucket, window_start) do update set hits = rate_limits.hits + 1`);
}

export const trustProxy = () => process.env.TRUST_PROXY === "1";

/** Request source for rate limiting (see the note above). */
export function clientSource(headers: Headers): string {
  if (!trustProxy()) return "direct";
  const ip = headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "";
  return /^[0-9a-fA-F:.]{2,45}$/.test(ip) ? ip : "unknown";
}

/** Per-source limit: as given behind a trusted proxy, x10 when every client shares "direct". */
export const sourceLimit = (limit: number) => (trustProxy() ? limit : limit * 10);

/** Bucket key for an email address that does not store the address itself. */
export const emailKey = (email: string) => sha256(email.trim().toLowerCase()).slice(0, 32);
