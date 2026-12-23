import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { requireSystemPageUser } from "@/lib/server/auth";
import { ACTIVITY_CATEGORIES, platformActivity } from "@/lib/server/platform";
import { istMidnight } from "@/lib/domain/analytics";
import { PageHead, Select, Unavailable } from "@/components/system/Platform";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";

export const dynamic = "force-dynamic";
type SP = { category?: string; from?: string; to?: string; q?: string; before?: string };

export default async function ActivityPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireSystemPageUser();
  const sp = await searchParams;
  const from = sp.from ? istMidnight(sp.from) : null;
  const toStart = sp.to ? istMidnight(sp.to) : null;
  const m = /^(.+)\|(\d+)$/.exec(sp.before ?? "");
  const cursor = m && !Number.isNaN(Date.parse(m[1]!)) ? { at: new Date(m[1]!).toISOString(), id: Number(m[2]) } : null;
  const [t, f, data] = await Promise.all([getTranslations("plat"), getFormatter(),
    platformActivity(user, { category: sp.category, from, to: toStart ? new Date(toStart.getTime() + 86_400_000) : null, search: sp.q, cursor }).catch(() => null)]);
  const keep = Object.fromEntries(Object.entries({ category: sp.category ?? "", from: sp.from ?? "", to: sp.to ?? "", q: sp.q ?? "" }).filter(([, v]) => v));
  const actor = (a: string) => (a === "you" ? t("act.you") : a === "system" ? t("act.system") : a === "device" ? t("act.device") : a);
  return (
    <div className="space-y-4">
      <PageHead title={t("nav.activity")} intro={t("act.intro")} />
      <form method="get" className="card flex flex-wrap items-end gap-3 p-4" role="search" aria-label={t("filters")}>
        <Select name="category" label={t("filters")} value={data?.category ?? "all"} options={ACTIVITY_CATEGORIES.map((c) => [c, t(`act.cat.${c}`)])} />
        <label className="flex min-w-0 flex-1 basis-36 flex-col gap-1 text-sm font-medium"><span>{t("act.from")}</span><input type="date" name="from" defaultValue={sp.from ?? ""} className="input" /></label>
        <label className="flex min-w-0 flex-1 basis-36 flex-col gap-1 text-sm font-medium"><span>{t("act.to")}</span><input type="date" name="to" defaultValue={sp.to ?? ""} className="input" /></label>
        <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm font-medium"><span>{t("act.searchLabel")}</span><input name="q" defaultValue={sp.q ?? ""} maxLength={40} className="input" autoComplete="off" /></label>
        <div className="flex gap-2"><button className="btn btn-primary min-h-11">{t("apply")}</button><Link href="/system/activity" className="btn btn-secondary min-h-11">{t("reset")}</Link></div>
      </form>
      {!data ? <Unavailable /> : data.items.length === 0 ? <EmptyState title={t("act.empty")} /> : (
        <section className="card p-2 sm:p-3" aria-label={t("nav.activity")}>
          <ul className="divide-y divide-line">
            {data.items.map((e) => (
              <li key={e.id} className="grid gap-1 p-2.5 text-sm sm:grid-cols-[11rem_minmax(0,1fr)_auto] sm:items-start sm:gap-3">
                <time className="muted" dateTime={e.at}>{f.dateTime(new Date(e.at), { dateStyle: "medium", timeStyle: "medium", timeZone: "Asia/Kolkata" })}</time>
                <div className="min-w-0">
                  <p className="font-mono font-semibold [overflow-wrap:anywhere]">{e.action}</p>
                  <p className="muted [overflow-wrap:anywhere]">{t("act.col.actor")}: {actor(e.actor)}{e.target ? ` · ${e.target}` : ""}</p>
                  {Object.keys(e.details).length > 0 && <p className="muted font-mono text-xs [overflow-wrap:anywhere]">{Object.entries(e.details).map(([k, v]) => `${k}=${String(v)}`).join(" · ")}</p>}
                </div>
                <Badge tone={e.outcome === "rejected" ? "danger" : "ok"}>{e.outcome === "rejected" ? t("act.rejected") : t("act.ok")}</Badge>
              </li>
            ))}
          </ul>
          {data.next && <Link className="btn btn-secondary btn-sm m-2 min-h-11" href={`/system/activity?${new URLSearchParams({ ...keep, before: `${data.next.at}|${data.next.id}` })}`}>{t("act.more")}</Link>}
        </section>
      )}
      <p className="muted text-sm">{t("act.appendOnly")}</p>
    </div>
  );
}
