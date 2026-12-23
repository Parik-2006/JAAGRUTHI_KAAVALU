import { z } from "zod";

// Phase 5.1: these schemas also run in the browser, under a Content-Security-Policy without 'unsafe-eval'.
// Zod's JIT probes for eval with `new Function` on first parse; the probe is caught, but the browser still
// reports a CSP violation. Jitless mode skips the probe (validation is identical, just not code-generated).
z.config({ jitless: true });

export const emailSchema = z.string().trim().toLowerCase().email().max(254);
export const passwordSchema = z.string().min(8).max(128).regex(/[A-Za-z]/).regex(/[0-9]/);
export const nameSchema = z.string().trim().min(2).max(60);
export const localeSchema = z.enum(["en", "kn", "hi"]);

export const registerSchema = z.object({ email: emailSchema, password: passwordSchema, name: nameSchema, locale: localeSchema });
export const loginSchema = z.object({ email: emailSchema, password: z.string().min(1).max(128) });
