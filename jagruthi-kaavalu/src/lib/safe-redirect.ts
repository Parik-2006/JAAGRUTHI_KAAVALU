/** Validates a post-login redirect target (shared by server pages, route handlers and the
 *  login form). Only same-origin paths are allowed. Rejected: absolute URLs, protocol-relative
 *  "//host", any backslash (browsers turn "/\host" into "//host"), control characters
 *  (tabs and newlines are stripped by URL parsers, so "/\t/host" becomes "//host"), and
 *  anything that does not resolve back to our own origin. */
export function safeNext(next: string | null | undefined, fallback = "/app"): string {
  if (typeof next !== "string" || next.length === 0 || next.length > 512) return fallback;
  if (!next.startsWith("/") || next.startsWith("//")) return fallback;
  if (/[\\\u0000-\u001f\u007f]/.test(next)) return fallback;
  let decoded = next;
  try { decoded = decodeURIComponent(next); } catch { return fallback; }
  if (decoded.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(decoded)) return fallback;
  try {
    const base = "http://same-origin.invalid";
    const u = new URL(next, base);
    if (u.origin !== base) return fallback;
    return u.pathname + u.search + u.hash;
  } catch {
    return fallback;
  }
}
