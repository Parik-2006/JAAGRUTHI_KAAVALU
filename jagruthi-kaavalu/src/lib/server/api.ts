import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { AppError, fromDbError } from "./errors";
import { isOutdatedSchemaError } from "./schema-guard";

export type Ok<T> = { ok: true; data: T };
export type Err = { ok: false; error: { code: string; issues?: unknown } };

// API responses carry private, per-user data: never store them in shared or browser caches.
const NO_STORE = { "Cache-Control": "private, no-store" };
export const ok = <T>(data: T, status = 200) => NextResponse.json({ ok: true, data } satisfies Ok<T>, { status, headers: NO_STORE });
export const fail = (code: string, status: number, issues?: unknown, retryAfter?: number) =>
  NextResponse.json({ ok: false, error: { code, issues } } satisfies Err, {
    status, headers: retryAfter ? { ...NO_STORE, "Retry-After": String(retryAfter) } : NO_STORE,
  });

/** Rejects cross-site state-changing requests (CSRF defence on top of SameSite=Lax cookies).
 *  Browsers always send Origin and Sec-Fetch-Site on cross-site POST/PATCH/DELETE. */
function sameOrigin(req: NextRequest) {
  if (req.headers.get("sec-fetch-site") === "cross-site") return false;
  const origin = req.headers.get("origin");
  if (!origin) return true; // non-browser clients (ESP32, curl) send no Origin; they use bearer auth
  try { return new URL(origin).host === (req.headers.get("x-forwarded-host") ?? req.headers.get("host")); }
  catch { return false; }
}

/** Request bodies are small JSON documents; device telemetry batches are the largest. */
const maxBody = (path: string) => (path.startsWith("/api/device/") || path.startsWith("/api/simulation") ? 256 * 1024 : 32 * 1024);

type Ctx<P> = { req: NextRequest; params: P };

export function route<S extends z.ZodType | undefined, P = Record<string, string>>(
  schema: S,
  fn: (input: S extends z.ZodType ? z.infer<S> : undefined, ctx: Ctx<P>) => Promise<unknown>,
) {
  return async (req: NextRequest, ctx: { params: Promise<P> }) => {
    try {
      const mutating = req.method !== "GET" && req.method !== "HEAD";
      if (mutating && !sameOrigin(req)) return fail("CSRF_REJECTED", 403);
      let input: unknown = undefined;
      if (schema) {
        let raw: unknown = null;
        if (mutating) {
          const limit = maxBody(req.nextUrl.pathname);
          // refuse before buffering when the client declares a large body
          if (Number(req.headers.get("content-length") ?? 0) > limit) return fail("PAYLOAD_TOO_LARGE", 413);
          const text = await req.text();
          if (Buffer.byteLength(text) > limit) return fail("PAYLOAD_TOO_LARGE", 413);
          try { raw = text ? JSON.parse(text) : null; } catch { raw = null; }
        } else raw = Object.fromEntries(req.nextUrl.searchParams);
        const parsed = schema.safeParse(raw);
        if (!parsed.success) return fail("VALIDATION_FAILED", 422, parsed.error.issues.map((i) => ({ path: i.path, code: i.code })));
        input = parsed.data;
      }
      const result = await fn(input as never, { req, params: await ctx.params });
      if (result instanceof Response) return result;
      return ok(result ?? null);
    } catch (e) {
      if (!(e instanceof AppError) && (await isOutdatedSchemaError(e))) {
        console.error("[api] database schema is older than the application: run `npm run db:migrate` (see docs/setup/FINAL_DATABASE_ADOPTION_RUNBOOK.md)", req.method, req.nextUrl.pathname);
        return fail("DATABASE_UPGRADE_REQUIRED", 503);
      }
      const appErr = e instanceof AppError ? e : fromDbError(e);
      if (appErr) return fail(appErr.code, appErr.status, undefined, appErr.retryAfter);
      console.error("[api]", req.method, req.nextUrl.pathname, e);
      return fail("INTERNAL_ERROR", 500);
    }
  };
}
