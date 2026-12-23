import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { requireSystemPageUser } from "@/lib/server/auth";
import { HOUSEHOLD_DEVICE, HOUSEHOLD_SORT, HOUSEHOLD_STATUS, PAGE_SIZE, platformHouseholds } from "@/lib/server/platform";
import { tutorialState } from "@/lib/server/queries";
import { PageHead, Pager, Select, Unavailable } from "@/components/system/Platform";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";

export const dynamic = "force-dynamic";
type SP = { search?: string; status?: string; device?: string; sort?: string; page?: string };

export default async function HouseholdsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireSystemPageUser();
  const sp = await searchParams;
  const [t, f, done, data] = await Promise.all([getTranslations("plat"), getFormatter(), tutorialState(user.id),
    platformHouseholds(user, { search: sp.search, status: sp.status, device: sp.device, sort: sp.sort, page: Number(sp.page ?? 1) || 1 }).catch(() => null)]);
  const fmt = (iso: string | null) => (iso ? f.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }) : t("never"));
  const day = (d: string) => f.dateTime(new Date(`${d}T00:00:00+05:30`), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  const tone = { connected: "ok", disconnected: "warn", never_reported: "warn", none: "muted" } as const;
  return (
    <div className="space-y-4">
      <PageHead title={t("nav.households")} intro={t("hh.intro")} tourKey="plat_households" tourDone={done.includes("plat_households")} />
      <form method="get" className="card flex flex-wrap items-end gap-3 p-4" role="search" aria-label={t("filters")} data-tour="plat_households-1">
        <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm font-medium">
          <span>{t("hh.searchLabel")}</span>
          <input name="search" defaultValue={data?.filters.search ?? ""} placeholder={t("hh.searchPh")} className="input" maxLength={12} autoComplete="off" />
        </label>
        <Select name="status" label={t("hh.status")} value={data?.filters.status ?? "all"} options={HOUSEHOLD_STATUS.map((v) => [v, t(`hh.st.${v}`)])} />
        <Select name="device" label={t("hh.device")} value={data?.filters.device ?? "all"} options={HOUSEHOLD_DEVICE.map((v) => [v, t(`hh.dev.${v}`)])} />
        <Select name="sort" label={t("hh.sort")} value={data?.filters.sort ?? "created_desc"} options={HOUSEHOLD_SORT.map((v) => [v, t(`hh.so.${v}`)])} />
        <div className="flex gap-2"><button className="btn btn-primary min-h-11">{t("apply")}</button><Link href="/system/households" className="btn btn-secondary min-h-11">{t("reset")}</Link></div>
      </form>
      {!data ? <Unavailable /> : data.items.length === 0 ? <EmptyState title={t("hh.empty")} /> : (
        <section aria-label={t("nav.households")} data-tour="plat_households-0">
          <ul className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
            {data.items.map((h) => (
              <li key={h.ref}>
                <Link href={`/system/households/${h.ref}`} className="card card-link block min-w-0 p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-mono text-base font-bold">{h.ref}</h2>
                    <Badge tone={h.status === "archived" ? "muted" : "ok"}>{t(`hh.st.${h.status}`)}</Badge>
                    {h.demo && <Badge tone="gold">{t("hh.demo")}</Badge>}
                  </div>
                  <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 text-sm">
                    <div><dt className="muted">{t("hh.col.registered")}</dt><dd>{day(h.createdOn)}</dd></div>
                    <div><dt className="muted">{t("hh.col.members")}</dt><dd>{h.members} · {t("hh.seats", { used: h.seatsUsed })}</dd></div>
                    <div><dt className="muted">{t("hh.col.device")}</dt><dd><Badge tone={tone[h.device]} dot>{t(`hh.devState.${h.device}`)}</Badge>{h.practice && <span className="muted ml-1 text-xs">+ {t("hh.practice")}</span>}</dd></div>
                    <div><dt className="muted">{t("hh.col.contact")}</dt><dd className="[overflow-wrap:anywhere]">{fmt(h.lastContact)}</dd></div>
                    <div><dt className="muted">{t("hh.col.consent")}</dt><dd>{h.researchConsent ? t("yes") : t("no")}</dd></div>
                    {h.pendingInvitations > 0 && <div><dt className="muted">{t("hh.col.seats")}</dt><dd>{t("hh.pendingInv", { n: h.pendingInvitations })}</dd></div>}
                  </dl>
                  <div className="mt-2 flex flex-wrap gap-1.5" aria-label={t("hh.col.issues")}>
                    {h.issues.length === 0 ? <span className="muted text-xs">{t("hh.col.issues")}: {t("none")}</span>
                      : h.issues.map((i) => <Badge key={i} tone="warn">{t(`hh.issue.${i}`)}</Badge>)}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
          <Pager path="/system/households" page={data.filters.page} total={data.total} size={PAGE_SIZE}
            params={Object.fromEntries(Object.entries({ search: data.filters.search, status: data.filters.status, device: data.filters.device, sort: data.filters.sort }).filter(([, v]) => v))} />
        </section>
      )}
      <p className="muted rounded-card bg-bg-2 p-3 text-sm" data-tour="plat_households-2">{t("hh.noActions")}</p>
    </div>
  );
}
