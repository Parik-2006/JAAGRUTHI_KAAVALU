"use client";
import { useTranslations } from "next-intl";
import { ChartCard, CHART_COLORS } from "@/components/charts/ChartCard";
export function EventCharts({ perDay }: { perDay: { day: string; real: number; sim: number }[] }) {
  const t = useTranslations();
  return <ChartCard kind="bar" title={t("analytics.warningsTitle")} explain={t("analytics.warningsExplain")} unit={t("analytics.count")} xKey="day" xFormat="date" data={perDay}
    series={[{ key: "real", label: t("sys.realOnly"), color: CHART_COLORS.d }, { key: "sim", label: t("sys.simOnly"), color: CHART_COLORS.c }]} />;
}
