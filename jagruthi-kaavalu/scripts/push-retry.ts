/* Phase 5: bounded Web Push retry processing (free, no queue service).
 *
 *   npm run notifications:retry                 one pass: retry due push deliveries, then exit
 *   npm run notifications:retry -- --watch      keep running, one pass every 30 s (Ctrl+C to stop)
 *
 * Uses the web application's own environment (DATABASE_URL = the restricted jk_app login; in database
 * mode also TENANT_SECRET_KEYS), because a retry is the same delivery path the web process uses.
 * Each due row is retried at most 3 attempts in total; before every retry the recipient's CURRENT
 * membership and preferences are re-checked. Logs counts only. Without VAPID keys nothing is sent
 * (rows are marked skipped: "push not configured"). In-app alerts never depend on this process. */
import { loadEnv } from "./env";

loadEnv();
const watch = process.argv.includes("--watch");
const { processPushRetries } = await import("../src/lib/server/services/notifications");
for (;;) {
  const n = await processPushRetries();
  console.log(`${new Date().toISOString()} push retries processed: ${n}`);
  if (!watch) break;
  await new Promise((r) => setTimeout(r, 30_000));
}
process.exit(0);
