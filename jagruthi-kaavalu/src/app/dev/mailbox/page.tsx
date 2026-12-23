import { notFound } from "next/navigation";
import Link from "next/link";
import { asService } from "@/lib/server/db";

export const dynamic = "force-dynamic";

/** Local-only stand-in for an email inbox. Disabled unless AUTH_MODE=local and LOCAL_MAILBOX=1. */
export default async function Mailbox() {
  if (process.env.AUTH_MODE === "supabase" || process.env.LOCAL_MAILBOX !== "1") notFound();
  const mails = await asService((tx) => tx`select id, to_email, subject, body, link, created_at from local_auth.mail_outbox order by id desc limit 50`);
  return (
    <main id="main" className="mx-auto max-w-2xl space-y-3 p-5">
      <h1 className="text-2xl font-bold">Local mailbox</h1>
      <p className="muted text-sm">Development only. These messages were not sent over the internet.</p>
      {mails.map((m) => (
        <article key={m.id} className="card p-4">
          <p className="text-sm text-ink-2">To {m.to_email} · {new Date(m.created_at).toLocaleString("en-IN")}</p>
          <h2 className="font-semibold">{m.subject}</h2>
          <p className="text-sm">{m.body}</p>
          {m.link && <Link href={new URL(m.link).pathname + new URL(m.link).search} className="mt-2 inline-block break-all text-sm font-semibold text-accent underline">{m.link}</Link>}
        </article>
      ))}
    </main>
  );
}
