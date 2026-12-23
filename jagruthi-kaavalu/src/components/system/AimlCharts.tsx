"use client";
import { useTranslations } from "next-intl";
import { ChartCard, CHART_COLORS } from "@/components/charts/ChartCard";
type P = { at: string; score: number | null; anomaly: boolean | null; cluster: number | null; f: Record<string, number> };
export function AimlCharts({ predictions, algorithm }: { predictions: P[]; algorithm: string }) {
  const t = useTranslations("sys");
  if (algorithm.toLowerCase().includes("kmeans")) {
    const byCluster = [...new Set(predictions.map((p) => p.cluster))].sort();
    const palette = [CHART_COLORS.a, CHART_COLORS.b, CHART_COLORS.c, CHART_COLORS.d, CHART_COLORS.e];
    const data = predictions.map((p) => ({ x: p.f.temperature_celsius, ...Object.fromEntries(byCluster.map((c) => [`c${c}`, p.cluster === c ? p.f.mq6_adc : null])) }));
    return <ChartCard kind="scatter" title={t("clusters")} explain="MQ-6 ADC vs temperature, coloured by cluster" unit="ADC" xKey="x" xFormat="raw" xUnit="°C" data={data}
      series={byCluster.map((c, i) => ({ key: `c${c}`, label: `cluster ${c}`, color: palette[i % palette.length]! }))} />;
  }
  const data = predictions.map((p) => ({ at: p.at, score: p.score, flagged: p.anomaly ? p.score : null }));
  return <ChartCard title={t("anomalies")} explain="Higher = less like the training data. Flagged points exceed the contamination cut-off." unit="score" data={data}
    series={[{ key: "score", label: "score", color: CHART_COLORS.c }, { key: "flagged", label: "flagged", color: CHART_COLORS.d }]} />;
}
