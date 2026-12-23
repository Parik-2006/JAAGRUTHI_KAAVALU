import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { requireSystemPageUser } from "@/lib/server/auth";
import { DEVICE_FILTERS, PAGE_SIZE, firmwareInventory, platformDevices } from "@/lib/server/platform";
import { tutorialState } from "@/lib/server/queries";
import { ProvisionForm } from "@/components/system/DeviceTools";
import { PageHead, Pager, Select, Unavailable } from "@/components/system/Platform";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";

export const dynamic = "force-dynamic";
type SP = { search?: string; filter?: string; firmware?: string; page?: string };

export default async function DevicesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireSystemPageUser();
  const sp = await searchParams;
  const [t, f, done, data, fw] = await Promise.all([getTranslations("plat"), getFormatter(), tutorialState(user.id),
    platformDevices(user, { search: sp.search, filter: sp.filter, firmware: sp.firmware, page: Number(sp.page ?? 1) || 1 }).catch(() => null),
    firmwareInventory(user).catch(() => [])]);
  const when = (iso: string | null) => (iso ? f.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }) : t("never"));
  const versions = [...new Set(fw.map((x) => x.firmware).filter((x): x is string => !!x))].sort();
  const tone = { connected: "ok", disconnected: "warn", never_reported: "warn", virtual: "info", revoked: "muted" } as const;
  const sensor = (v: boolean | null) => (v === null ? t("dev.sensorNone") : v ? t("dev.sensorOk") : t("dev.sensorBad"));
  return (
    <div className="space-y-4">
      <PageHead title={t("nav.devices")} intro={t("dev.intro")} tourKey="plat_devices" tourDone={done.includes("plat_devices")} />
      <div data-tour="plat_devices-0"><ProvisionForm /></div>
      <form method="get" className="card flex flex-wrap items-end gap-3 p-4" role="search" aria-label={t("filters")} data-tour="plat_devices-1">
        <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm font-medium">
          <span>{t("dev.searchLabel")}</span>
          <input name="search" defaultValue={data?.filters.search ?? ""} className="input" maxLength={20} autoComplete="off" />
        </label>
        <Select name="filter" label={t("filters")} value={data?.filters.filter ?? "all"} options={DEVICE_FILTERS.map((v) => [v, t(`dev.filter.${v}`)])} />
        <Select name="firmware" label={t("dev.firmware")} value={data?.filters.firmware ?? ""} options={[["", t("dev.anyFirmware")], ["unknown", t("dev.unknownFirmware")], ...versions.map((v) => [v, v] as [string, string])]} />
        <div className="flex gap-2"><button className="btn btn-primary min-h-11">{t("apply")}</button><Link href="/system/devices" className="btn btn-secondary min-h-11">{t("reset")}</Link></div>
      </form>
      <p className="muted text-sm" data-tour="plat_devices-2">{t("dev.intro")}</p>
      {!data ? <Unavailable /> : data.items.length === 0 ? <EmptyState title={t("dev.empty")} /> : (
        <section aria-label={t("nav.devices")} data-tour="plat_devices-3">
          <ul className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
            {data.items.map((d) => (
              <li key={d.id}>
                <Link href={`/system/devices/${d.id}`} className="card card-link block min-w-0 p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-mono text-base font-bold [overflow-wrap:anywhere]">{d.serial}</h2>
                    <Badge>{t(`dev.kind.${d.kind}`)}</Badge>
                    <Badge tone={tone[d.connectivity as keyof typeof tone]} dot>{t(`dev.conn.${d.connectivity}`)}</Badge>
                  </div>
                  <p className="muted text-sm [overflow-wrap:anywhere]">{d.name}</p>
                  <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 text-sm">
                    <div><dt className="muted">{t("dev.col.state")}</dt><dd>{t(`dev.state.${d.state}`)}</dd></div>
                    <div><dt className="muted">{t("dev.col.household")}</dt><dd className="font-mono">{d.householdRef ?? "--"}</dd></div>
                    <div><dt className="muted">{t("dev.col.firmware")}</dt><dd className="[overflow-wrap:anywhere]">{d.firmware ?? t("dev.unknownFirmware")}</dd></div>
                    <div><dt className="muted">{t("dev.col.contact")}</dt><dd className="[overflow-wrap:anywhere]">{when(d.lastContact)}</dd></div>
                    {d.kind === "physical" && <div className="col-span-2"><dt className="muted">{t("dev.col.sensors")}</dt>
                      <dd>MQ-6 {sensor(d.sensors.mq6)} · MQ-2 {sensor(d.sensors.mq2)} · DHT22 {sensor(d.sensors.dht)}</dd></div>}
                  </dl>
                </Link>
              </li>
            ))}
          </ul>
          <Pager path="/system/devices" page={data.filters.page} total={data.total} size={PAGE_SIZE}
            params={Object.fromEntries(Object.entries({ search: data.filters.search, filter: data.filters.filter, firmware: data.filters.firmware }).filter(([, v]) => v))} />
        </section>
      )}
      <p className="muted rounded-card bg-bg-2 p-3 text-sm">{t("dev.noValve")}</p>
    </div>
  );
}
