import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ArrowLeft } from "lucide-react";
import { requireSystemPageUser } from "@/lib/server/auth";
import { platformHouseholdDetail } from "@/lib/server/platform";
import { KV, PageHead, Section } from "@/components/system/Platform";
import { Badge } from "@/components/ui/Badge";

export const dynamic = "force-dynamic";

export default async function HouseholdDetail({ params }: { params: Promise<{ ref: string }> }) {
  const user = await requireSystemPageUser();
  const { ref } = await params;
  const [t, f] = await Promise.all([getTranslations("plat"), getFormatter()]);
  const h = await platformHouseholdDetail(user, ref).catch(() => null);
  if (!h) notFound();
  const day = (d: string | null) => (d ? f.dateTime(new Date(`${String(d).slice(0, 10)}T00:00:00+05:30`), { dateStyle: "medium", timeZone: "Asia/Kolkata" }) : "--");
  const when = (iso: string | null) => (iso ? f.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }) : t("never"));
  const sensor = (v: boolean | null) => (v === null ? t("dev.sensorNone") : v ? t("dev.sensorOk") : t("dev.sensorBad"));
  return (
    <div className="space-y-4">
      <Link href="/system/households" className="btn btn-ghost btn-sm -ml-2 min-h-11"><ArrowLeft size={16} aria-hidden />{t("back")}</Link>
      <PageHead title={t("hh.detailTitle", { ref: h.ref })} intro={t("hh.intro")} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title={t("hh.lifecycle")}>
          <KV items={[
            [t("hh.registeredOn"), day(h.createdOn)], [t("hh.archivedOn"), h.archivedOn ? day(h.archivedOn) : t("hh.notArchived")],
            [t("hh.st.demonstration"), h.isDemonstration ? t("yes") : t("no")], [t("hh.col.consent"), h.researchConsent ? t("yes") : t("no")],
            [t("hh.membersCount"), String(h.members)], [t("hh.admin"), h.adminAssigned ? t("yes") : t("no")],
            [t("hh.col.seats"), `${t("hh.seats", { used: h.seatsUsed })} · ${t("hh.pendingInv", { n: h.pendingInvitations })}`],
          ]} />
        </Section>
        <Section title={t("hh.incidents30")} explain={t("an.noForecast")}>
          <KV items={[[t("hh.real"), String(h.incidents30d.real)], [t("hh.testMode"), String(h.incidents30d.testMode)],
            [t("hh.practiceInc"), String(h.incidents30d.practice)], [t("hh.activeNow"), String(h.incidents30d.activeNow)]]} />
        </Section>
      </div>
      <Section title={t("hh.devices")}>
        {h.devices.length === 0 ? <p className="muted text-sm">{t("hh.issue.no_device")}</p> : (
          <ul className="space-y-2">
            {h.devices.map((d) => (
              <li key={d.id} className="rounded-card border border-line p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={`/system/devices/${d.id}`} className="font-mono font-semibold text-accent underline-offset-2 hover:underline">{d.serial}</Link>
                  <Badge>{t(`dev.kind.${d.kind}`)}</Badge><Badge>{t(`dev.state.${d.state}`)}</Badge>
                  {d.kind === "physical" && <Badge tone={d.connected ? "ok" : "warn"} dot>{d.lastContact === null ? t("dev.conn.never_reported") : d.connected ? t("dev.conn.connected") : t("dev.conn.disconnected")}</Badge>}
                </div>
                <p className="muted mt-1">{t("dev.col.firmware")}: {d.firmware ?? t("dev.unknownFirmware")} · {t("dev.col.contact")}: {when(d.lastContact)} · {t("dev.paired")}: {day(d.pairedOn)}</p>
                {d.kind === "physical" && <p className="muted">{t("dev.col.sensors")}: MQ-6 {sensor(d.sensorsValid.mq6)} · MQ-2 {sensor(d.sensorsValid.mq2)} · DHT22 {sensor(d.sensorsValid.dht)}</p>}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <p className="muted rounded-card bg-bg-2 p-3 text-sm">{t("hh.noActions")}</p>
    </div>
  );
}
