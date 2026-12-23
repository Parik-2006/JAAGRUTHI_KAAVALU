"use client";
import { useTranslations } from "next-intl";
import { ChartCard, CHART_COLORS } from "@/components/charts/ChartCard";
import type { sysAnalysis } from "@/lib/server/system";

type D = Awaited<ReturnType<typeof sysAnalysis>>;

/** Each sensor on its own ADC axis; percentages and ADC are never mixed on one axis. */
export function AnalysisCharts({ data }: { data: D }) {
  const t = useTranslations("sys");
  const s = data.series;
  const last = s.at(-1);
  return (
    <div className="space-y-4" data-tour="sys_analysis-0">
      <p className="muted text-sm">{data.count} readings · source {data.source} · {t("drift")}: MQ-6 {data.drift.mq6 ?? "--"} / MQ-2 {data.drift.mq2 ?? "--"} ADC/day ({data.drift.calibrations} calibrations)</p>
      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard title={`MQ-6 · ${t("movingAvg")}`} explain={t("adcNote")} unit="ADC" data={s} series={[{ key: "mq6", label: "MQ-6", color: CHART_COLORS.a }, { key: "mq6Ma", label: t("movingAvg"), color: CHART_COLORS.e, dashed: true }]}
          refs={last ? [{ y: last.mq6Baseline ?? 239, label: t("baseline"), color: CHART_COLORS.e }, { y: last.mq6Threshold ?? 339, label: t("threshold"), color: CHART_COLORS.d }] : []} />
        <ChartCard title={`MQ-2 · ${t("movingAvg")}`} explain={t("adcNote")} unit="ADC" data={s} series={[{ key: "mq2", label: "MQ-2", color: CHART_COLORS.b }, { key: "mq2Ma", label: t("movingAvg"), color: CHART_COLORS.e, dashed: true }]}
          refs={last ? [{ y: last.mq2Baseline ?? 775, label: t("baseline"), color: CHART_COLORS.e }, { y: last.mq2Threshold ?? 1007, label: t("threshold"), color: CHART_COLORS.d }] : []} />
        <ChartCard title={t("deviation")} explain="(reading - baseline) / baseline" unit="%" data={s} series={[{ key: "mq6Dev", label: "MQ-6", color: CHART_COLORS.a }, { key: "mq2Dev", label: "MQ-2", color: CHART_COLORS.b }]} />
        <ChartCard title={t("rateOfChange")} explain="difference from previous sample" unit="ADC" data={s} series={[{ key: "mq6Roc", label: "MQ-6", color: CHART_COLORS.a }, { key: "mq2Roc", label: "MQ-2", color: CHART_COLORS.b }]} />
        <ChartCard title={t("stdDev")} explain="window = 8 samples" unit="ADC" data={s} series={[{ key: "mq6Sd", label: "MQ-6", color: CHART_COLORS.a }, { key: "mq2Sd", label: "MQ-2", color: CHART_COLORS.b }]} />
        <ChartCard kind="scatter" title={t("envRelation")} explain="MQ-6 ADC against temperature" unit="ADC" xKey="t" xFormat="raw" xUnit="°C" data={s.filter((r) => r.t !== null)}
          series={[{ key: "mq6", label: "MQ-6", color: CHART_COLORS.a }]} />
      </div>
    </div>
  );
}
