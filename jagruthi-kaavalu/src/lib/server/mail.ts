import "server-only";
import { asService } from "./db";

/**
 * Outgoing mail. Local mode writes to local_auth.mail_outbox, readable at /dev/mailbox
 * (development only). No paid or unverified SMTP provider is wired in; see
 * docs/setup/FREE_TIER_AND_COST_AUDIT.md. In Supabase mode, auth emails are sent by Supabase
 * Auth itself and invitations are shared as links by the household admin.
 */
export async function sendMail(to: string, subject: string, body: string, link?: string) {
  if (process.env.AUTH_MODE === "supabase") return { delivered: false as const, channel: "link" as const };
  await asService((tx) => tx`insert into local_auth.mail_outbox (to_email, subject, body, link)
    values (${to}, ${subject}, ${body}, ${link ?? null})`);
  return { delivered: true as const, channel: "local_outbox" as const };
}
