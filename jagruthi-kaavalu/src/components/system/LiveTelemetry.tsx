"use client";
import { useFormatter, useTranslations } from "next-intl";
import { usePoll } from "@/hooks/usePoll";
import { ChartCard, CHART_COLORS } from "@/components/charts/ChartCard";
import { Badge } from "@/components/ui/Badge";

type Row = { at: string; mq6: number | null; mq2: number | null; t: number | null; h: number | null; ir: boolean | null; mq6Baseline: number | null; mq2Baseline: number | null;
  mq6Threshold: number | null; mq2Threshold: number | null; mq6Valid: boolean; mq2Valid: boolean; dhtValid: boolean; leds: null | { r: unknown; g: unknown; b: unknown };
  buzzer: boolean | null; relay: boolean | null; status: string | null; uptime: number | null; dataSource: string; flags: string[] };

const onOff = (v: unknown) => (v === null || v === undefined ? "n/a" : v ? "ON" : "off");

export function LiveTelemetry({ deviceId }: { deviceId: string }) {
  const t = useTranslations("sys");
  const f = useFormatter();
  const { data, lastOk } = usePoll<{ source: string; rows: Row[] }>(`/api/system/telemetry?deviceId=${deviceId}&minutes=15`, 3000);
  const rows = data?.rows ?? [];
  const last = rows.at(-1);
  const stale = !last || Date.now() - new Date(last.at).getTime() > 90_000;
  return (
    <div className="space-y-4" data-tour="sys_telemetry-0">
      <div className="card grid grid-cols-2 gap-3 p-4 text-sm sm:grid-cols-4">
        <div><p className="muted">MQ-6 (ADC)</p><p className="text-2xl font-bold tabular-nums">{last?.mq6 ?? "--"}</p><p className="muted text-xs">{t("baseline")} {last?.mq6Baseline ?? "--"} · {t("threshold")} {last?.mq6Threshold ?? "--"}</p></div>
        <div><p className="muted">MQ-2 (ADC)</p><p className="text-2xl font-bold tabular-nums">{last?.mq2 ?? "--"}</p><p className="muted text-xs">{t("baseline")} {last?.mq2Baseline ?? "--"} · {t("threshold")} {last?.mq2Threshold ?? "--"}</p></div>
        <div><p className="muted">DHT22</p><p className="text-lg font-bold">{last?.t ?? "--"} °C · {last?.h ?? "--"} %</p></div>
        <div><p className="muted">IR · status</p><p className="text-lg font-bold">{onOff(last?.ir)} · {last?.status ?? "--"}</p></div>
        <div className="col-span-2 sm:col-span-4 flex flex-wrap items-center gap-2">
          <Badge tone={data?.source === "REAL" ? "ok" : "info"}>{t("dataSource")}: {data?.source ?? "--"}</Badge>
          {stale && <Badge tone="warn">stale</Badge>}
          <span className="muted">LED R/G/B {onOff(last?.leds?.r)}/{onOff(last?.leds?.g)}/{onOff(last?.leds?.b)} · buzzer {onOff(last?.buzzer)} · relay {onOff(last?.relay)}</span>
          {last?.flags?.length ? <span className="muted">flags: {last.flags.join(", ")}</span> : null}
          <span className="muted ml-auto text-xs">{lastOk ? f.dateTime(new Date(lastOk), { timeStyle: "medium" }) : ""}</span>
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard title="MQ-6" explain={t("adcNote")} unit="ADC" data={rows} series={[{ key: "mq6", label: "MQ-6", color: CHART_COLORS.a }]}
          refs={last ? [{ y: last.mq6Baseline ?? 239, label: t("baseline"), color: CHART_COLORS.e }, { y: last.mq6Threshold ?? 339, label: t("threshold"), color: CHART_COLORS.d }] : []} />
        <ChartCard title="MQ-2" explain={t("adcNote")} unit="ADC" data={rows} series={[{ key: "mq2", label: "MQ-2", color: CHART_COLORS.b }]}
          refs={last ? [{ y: last.mq2Baseline ?? 775, label: t("baseline"), color: CHART_COLORS.e }, { y: last.mq2Threshold ?? 1007, label: t("threshold"), color: CHART_COLORS.d }] : []} />
      </div>
    </div>
  );
}
