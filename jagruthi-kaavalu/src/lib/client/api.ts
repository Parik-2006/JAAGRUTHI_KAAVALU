"use client";

export class ApiError extends Error {
  constructor(public code: string, public status: number) { super(code); }
}

/** JSON fetch wrapper for our route handlers. Throws ApiError with the server's error code. */
export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
      headers: opts.body === undefined ? undefined : { "content-type": "application/json" },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: opts.signal, credentials: "same-origin", cache: "no-store",
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError("NETWORK", 0);
  }
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.ok) throw new ApiError(json?.error?.code ?? "INTERNAL_ERROR", res.status);
  return json.data as T;
}

export function newIdempotencyKey() {
  return `web-${crypto.randomUUID()}`;
}
