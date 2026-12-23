import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ArrowLeft } from "lucide-react";
import { requireSystemPageUser } from "@/lib/server/auth";
import { platformDeviceDetail } from "@/lib/server/platform";
import { DeviceActions } from "@/components/system/DeviceActions";
import { KV, PageHead, Section } from "@/components/system/Platform";
import { Badge } from "@/components/ui/Badge";

export const dynamic = "force-dynamic";

export default async function DeviceDetail({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireSystemPageUser();
  const { id } = await params;
  const [t, f] = await Promise.all([getTranslations("plat"), getFormatter()]);
  const d = await platformDeviceDetail(user, id).catch(() => null);
  if (!d) notFound();
  const when = (iso: string | null) => (iso ? f.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }) : t("never"));
  const yn = (v: boolean | null) => (v === null ? t("unknown") : v ? t("yes") : t("no"));
  const sensor = (v: boolean | null) => (v === null ? t("dev.sensorNone") : v ? t("dev.sensorOk") : t("dev.sensorBad"));
  const conn = d.kind === "virtual" ? "virtual" : d.state === "revoked" ? "revoked" : d.lastContact === null ? "never_reported" : d.connected ? "connected" : "disconnected";
  const r = d.reported;
  return (
    <div className="space-y-4">
      <Link href="/system/devices" className="btn btn-ghost btn-sm -ml-2 min-h-11"><ArrowLeft size={16} aria-hidden />{t("back")}</Link>
      <PageHead title={d.serial} intro={d.name}
        actions={<><Badge>{t(`dev.kind.${d.kind}`)}</Badge><Badge tone={conn === "connected" ? "ok" : conn === "virtual" ? "info" : "warn"} dot>{t(`dev.conn.${conn}`)}</Badge></>} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title={t("dev.identity")}>
          <KV items={[
            [t("dev.col.state"), t(`dev.state.${d.state}`)], [t("dev.col.household"), d.householdRef ?? t("dev.notPaired")],
            [t("dev.registered"), when(d.registeredAt)], [t("dev.paired"), d.pairedAt ? when(d.pairedAt) : t("dev.notPaired")],
            [t("dev.col.firmware"), d.firmware ?? t("dev.unknownFirmware")], [t("dev.col.contact"), when(d.lastContact)],
            [t("dev.interval"), d.sampleIntervalMs ? `${f.number(d.sampleIntervalMs)} ms` : t("unknown")], [t("dev.window"), `${f.number(d.evidenceWindowS)} s`],
          ]} />
        </Section>
        <Section title={t("dev.reported")} explain={t("dev.reportedAsOf", { when: when(d.statusAt) })}>
          <KV items={[
            ["MQ-6", sensor(r.mq6)], ["MQ-2", sensor(r.mq2)], ["DHT22", sensor(r.dht)], [t("dev.warmingUp"), yn(r.warmingUp)],
            [t("dev.uptime"), r.uptimeS === null ? t("unknown") : `${Math.floor(r.uptimeS / 3600)} h ${Math.floor((r.uptimeS % 3600) / 60)} min`],
            [t("dev.rssi"), r.rssiDbm === null ? t("unknown") : `${r.rssiDbm} dBm`], [t("dev.commErrors"), r.commErrors === null ? t("unknown") : String(r.commErrors)],
            [t("dev.valve"), `${r.valveReported ?? t("unknown")} · ${r.valveMode ?? "--"}`], [t("dev.valveValidated"), yn(d.valveValidated)],
          ]} />
        </Section>
        <Section title={t("dev.credentials")}>
          <KV items={[
            [t("dev.liveCredential"), yn(d.credential.live)], [t("dev.issuedAt"), when(d.credential.issuedAt)],
            [t("dev.revokedCount"), String(d.credential.revokedCount)],
            [t("dev.pairingPending"), d.credential.pairingPending ? `${t("yes")} · ${t("dev.expires", { when: when(d.credential.pairingExpiresAt) })}` : t("no")],
          ]} />
        </Section>
        <Section title={t("dev.quality")}>
          {!d.quality24h ? <p className="muted text-sm">{t("dev.conn.virtual")}</p> : (
            <KV items={[[t("dev.readings"), f.number(d.quality24h.readings)], [t("dev.invalidGas"), f.number(d.quality24h.invalidGas)],
              [t("dev.invalidEnv"), f.number(d.quality24h.invalidEnv)], [t("dev.seqGaps"), f.number(d.quality24h.sequenceGaps)], [t("dev.clockFlags"), f.number(d.quality24h.clockFlags)]]} />
          )}
        </Section>
      </div>
      <Section title={t("dev.actions")}>
        <DeviceActions id={d.id} paired={d.paired} physical={d.kind === "physical"} revoked={d.state === "revoked"} />
      </Section>
    </div>
  );
}
