import { CHART_COLORS } from "@/components/charts/ChartCard";
import type { HouseholdAnalytics } from "@/lib/server/analytics/service";

/* Chart definitions shared by the screen sections and the printed report, so both media show
 * exactly the same series from the same authorised payload. Presentation only: every value comes
 * from the analytics service; nothing is recalculated here except calendar padding (empty days). */

type A = HouseholdAnalytics;
// next-intl translator (the "an" namespace, plus root-namespace translator for severities)
type T = (key: string, values?: Record<string, string | number>) => string;

const IST = 5.5 * 3_600_000, DAY = 86_400_000;
export const xFormatFor = (a: A) => (a.range.bucket === "1 day" ? "date" : a.range.bucket === "1 hour" ? "datetime" : "time") as "date" | "datetime" | "time";

export function gasChart(a: A, t: T) {
  const s = a.sensor.summary;
  const th = a.device?.thresholds;
  return {
    title: t("gasTitle"), explain: t("gasExplain"), unit: t("unitRaw"), xFormat: xFormatFor(a),
    badge: a.source === "practice" ? t("badgePractice") : undefined,
    data: a.sensor.buckets.map((b) => ({ at: b.at, mq6: b.mq6Max, mq2: b.mq2Max, mq6Min: b.mq6Min, mq6Avg: b.mq6Avg, mq2Min: b.mq2Min, mq2Avg: b.mq2Avg, n: b.n, valid: b.valid })),
    summary: s && s.mq6.max !== null ? t("gasSummary", { min: s.mq6.min ?? 0, max: s.mq6.max, n: s.validGas }) : t("noReadings"),
    series: [{ key: "mq6", label: t("mq6"), color: CHART_COLORS.a }, { key: "mq2", label: t("mq2"), color: CHART_COLORS.c, dashed: true }],
    // short labels at opposite corners so they do not collide with each other or the lines
    refs: th ? [{ y: th.mq6, label: t("thresholdShort", { sensor: "MQ-6" }), color: CHART_COLORS.b, position: "insideBottomRight" as const },
                { y: th.mq2, label: t("thresholdShort", { sensor: "MQ-2" }), color: CHART_COLORS.e, position: "insideTopRight" as const }] : [],
    tableExtra: [{ key: "mq6Min", label: `MQ-6 ${t("min")}` }, { key: "mq6Avg", label: `MQ-6 ${t("avg")}` }, { key: "mq2Min", label: `MQ-2 ${t("min")}` },
      { key: "mq2Avg", label: `MQ-2 ${t("avg")}` }, { key: "n", label: t("readings") }, { key: "valid", label: t("validReadings") }],
  };
}

export function envCharts(a: A, t: T) {
  const s = a.sensor.summary;
  const data = a.sensor.buckets.map((b) => ({ at: b.at, t: b.tAvg, tMin: b.tMin, tMax: b.tMax, h: b.hAvg, hMin: b.hMin, hMax: b.hMax }));
  const badge = a.source === "practice" ? t("badgePractice") : undefined;
  const sum = (label: string, v: { min: number | null; avg: number | null; max: number | null } | undefined) =>
    v && v.avg !== null ? t("envSummary", { label, min: v.min ?? 0, avg: v.avg, max: v.max ?? 0 }) : t("noReadings");
  return {
    temperature: { title: t("tempTitle"), explain: t("tempExplain"), unit: "°C", data, xFormat: xFormatFor(a), badge, summary: sum(t("tempTitle"), s?.t),
      series: [{ key: "t", label: t("tempTitle"), color: CHART_COLORS.b }], tableExtra: [{ key: "tMin", label: `${t("min")} (°C)` }, { key: "tMax", label: `${t("max")} (°C)` }] },
    humidity: { title: t("humTitle"), explain: t("humExplain"), unit: "%", data, xFormat: xFormatFor(a), badge, summary: sum(t("humTitle"), s?.h),
      series: [{ key: "h", label: t("humTitle"), color: CHART_COLORS.c }], tableExtra: [{ key: "hMin", label: `${t("min")} (%)` }, { key: "hMax", label: `${t("max")} (%)` }] },
  };
}

/** Daily availability. Partial days (pairing day, today) are drawn lighter; the table shows the
 *  measured hours behind each percentage. */
export function availabilityChart(a: A, t: T) {
  const c = a.coverage && a.coverage.reason === null ? a.coverage : null;
  if (!c) return null;
  const data = c.daily.map((d) => ({ day: d.day, pct: d.pct, measuredH: Math.round((d.totalMs / 3_600_000) * 10) / 10, partial: d.totalMs < DAY - 1000 ? 1 : 0 }));
  return {
    kind: "bar" as const, title: t("availTitle"), explain: t("availExplain"), unit: "%", xKey: "day", xFormat: "date" as const, yDomain: [0, 100] as [number, number],
    data, series: [{ key: "pct", label: t("monitored"), color: CHART_COLORS.f }],
    barFill: (row: Record<string, unknown>) => (row.partial ? CHART_COLORS.fLight : undefined),
    note: data.some((d) => d.partial) ? t("partialDayNote") : undefined,
    tableExtra: [{ key: "measuredH", label: t("measuredHours") }],
    summary: t("availSummary", { pct: c.monitoredPct ?? 0, days: c.daily.length }),
  };
}

/** Incidents per IST day over the whole period, with explicit zero days (the explanation states
 *  that zero recorded incidents does not mean zero risk). */
export function incidentChart(a: A, t: T, tr: T) {
  const al = a.alerts;
  const byDay = new Map(al.byDay.map((d) => [d.day, d]));
  const data: Record<string, unknown>[] = [];
  const first = Math.floor((Date.parse(a.range.from) + IST) / DAY) * DAY - IST;
  for (let d = first; d < Date.parse(a.range.to); d += DAY) {
    const key = new Date(d + IST).toISOString().slice(0, 10);
    const v = byDay.get(key);
    data.push({ day: new Date(d).toISOString(), critical: v?.critical ?? 0, warning: v?.warning ?? 0, info: v?.info ?? 0 });
  }
  return {
    kind: "bar" as const, title: t("alertsTitle"), explain: t("alertsExplain"), unit: t("count"), xKey: "day", xFormat: "date" as const, integer: true,
    badge: a.source === "practice" ? t("badgePractice") : undefined, data,
    series: [{ key: "critical", label: tr("severity.critical"), color: CHART_COLORS.d, stack: "s" }, { key: "warning", label: tr("severity.warning"), color: CHART_COLORS.b, stack: "s" },
      { key: "info", label: tr("severity.info"), color: CHART_COLORS.c, stack: "s" }],
    summary: t("alertsSummary", { n: al.total, critical: al.bySeverity.critical }),
  };
}
