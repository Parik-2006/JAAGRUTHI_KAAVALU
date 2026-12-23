"use client";
import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis, ZAxis } from "recharts";
import { Table2, LineChart as LineIcon } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";
import { Badge } from "@/components/ui/Badge";

import { CHART_COLORS } from "./colors";
export { CHART_COLORS };

type Series = { key: string; label: string; color: string; dashed?: boolean; stack?: string };
type Ref = { y: number; label: string; color: string; position?: "insideTopRight" | "insideBottomRight" | "insideTopLeft" | "insideBottomLeft" };

/** Chart card used on screen and in the printed report.
 *  screen: responsive width (ResponsiveContainer), tooltip, accessible table alternative.
 *  print:  explicit width for the A4 content area (a responsive container cannot re-measure
 *          while the browser lays out a print page), no interactive parts.
 *  Lines are drawn point-to-point (no smoothing that could hide peaks) and break at empty
 *  buckets (null). Animations are off. */
export function ChartCard({ title, explain, data, series, unit, kind = "line", xKey = "at", xFormat = "time", refs = [], height = 240, yDomain, xUnit,
  badge, summary, tableExtra, variant = "screen", printWidth = 680, integer = false, barFill, note }: {
  title: string; explain: string; data: Record<string, unknown>[]; series: Series[]; unit: string; kind?: "line" | "bar" | "scatter";
  xKey?: string; xFormat?: "time" | "date" | "datetime" | "raw"; refs?: Ref[]; height?: number; yDomain?: [number | "auto", number | "auto"]; xUnit?: string;
  badge?: string; summary?: string; tableExtra?: { key: string; label: string }[]; variant?: "screen" | "print"; printWidth?: number;
  /** integer-only Y ticks (counts) */ integer?: boolean;
  /** per-bar fill (e.g. lighter bars for partial days) */ barFill?: (row: Record<string, unknown>) => string | undefined;
  /** short note under the chart (e.g. what lighter bars mean) */ note?: string;
}) {
  const t = useTranslations("analytics");
  const f = useFormatter();
  const [table, setTable] = useState(false);
  const print = variant === "print";
  const fx = (v: unknown) => {
    const d = new Date(String(v));
    return xFormat === "time" ? f.dateTime(d, { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })
      : xFormat === "date" ? f.dateTime(d, { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })
      : xFormat === "datetime" ? f.dateTime(d, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) : String(v);
  };
  const fy = (v: number) => f.number(v, { maximumFractionDigits: integer ? 0 : 1 });
  const has = data.some((d) => series.some((s) => d[s.key] !== null && d[s.key] !== undefined));
  const axisColor = "#5A5E55";
  const common = { data, margin: { top: 10, right: 8, bottom: 2, left: 0 }, ...(print ? { width: printWidth, height } : {}) };
  const axisX = <XAxis dataKey={xKey} tickFormatter={fx} tick={{ fontSize: 10, fill: axisColor }} minTickGap={36} interval="preserveStartEnd"
    type={kind === "scatter" ? "number" : "category"} tickMargin={4}
    label={xUnit ? { value: xUnit, position: "insideBottomRight", offset: -2, fontSize: 10, fill: axisColor } : undefined} domain={kind === "scatter" ? ["auto", "auto"] : undefined} />;
  const axisY = <YAxis tick={{ fontSize: 10, fill: axisColor }} width={46} domain={yDomain ?? ["auto", "auto"]} allowDecimals={!integer} tickFormatter={fy}
    label={{ value: unit, angle: -90, position: "insideLeft", offset: 8, fontSize: 10, fill: axisColor, style: { textAnchor: "middle" } }} />;
  const tip = print ? null : <Tooltip labelFormatter={(l) => (kind === "scatter" ? `${l}` : fx(l))} formatter={(v) => [v === null || v === undefined ? "--" : `${f.number(Number(v))} ${unit}`]}
    contentStyle={{ background: "#FFFDF7", border: "1px solid #DDD5C5", borderRadius: 12, fontSize: 12 }} wrapperStyle={{ zIndex: 5, maxWidth: "80vw" }} allowEscapeViewBox={{ x: false, y: false }} />;
  const legend = <Legend wrapperStyle={{ fontSize: 11, lineHeight: "16px" }} iconSize={10} />;
  const cols = [...series.map((s) => ({ key: s.key, label: `${s.label} (${unit})` })), ...(tableExtra ?? [])];
  const chart = (
    kind === "bar" ? (
      <BarChart {...common}><CartesianGrid stroke="#DDD5C5" vertical={false} />{axisX}{axisY}{tip}{legend}
        {series.map((s) => (
          <Bar key={s.key} dataKey={s.key} name={s.label} fill={s.color} stackId={s.stack} maxBarSize={44} radius={s.stack ? undefined : [5, 5, 0, 0]} isAnimationActive={false}>
            {barFill && data.map((row, i) => <Cell key={i} fill={barFill(row) ?? s.color} />)}
          </Bar>
        ))}</BarChart>
    ) : kind === "scatter" ? (
      <ScatterChart {...common}><CartesianGrid stroke="#DDD5C5" />{axisX}{axisY}<ZAxis range={[24, 24]} />{tip}{legend}
        {series.map((s) => <Scatter key={s.key} name={s.label} data={data} dataKey={s.key} fill={s.color} isAnimationActive={false} />)}</ScatterChart>
    ) : (
      <LineChart {...common}><CartesianGrid stroke="#DDD5C5" vertical={false} />{axisX}{axisY}{tip}{legend}
        {refs.map((r) => <ReferenceLine key={r.label} y={r.y} ifOverflow="extendDomain" stroke={r.color} strokeDasharray="5 4"
          label={{ value: r.label, fill: r.color, fontSize: 10, position: r.position ?? "insideTopRight" }} />)}
        {series.map((s) => <Line key={s.key} type="linear" dataKey={s.key} name={s.label} stroke={s.color} strokeWidth={print ? 1.5 : 2} dot={data.length <= 40 ? { r: 2 } : false}
          connectNulls={false} strokeDasharray={s.dashed ? "4 3" : undefined} isAnimationActive={false} />)}</LineChart>
    )
  );
  if (print) {
    return (
      <figure className="print-figure min-w-0">
        <figcaption className="flex flex-wrap items-baseline gap-x-2 font-bold">{title}{badge && <span className="text-xs font-semibold text-info">[{badge}]</span>}</figcaption>
        <p className="muted text-xs leading-snug">{explain}</p>
        <div className="mt-1.5" role="img" aria-label={`${title}. ${summary ?? explain}`}>
          {has ? chart : <p className="muted py-6 text-center text-sm">{t("noData")}</p>}
        </div>
        {note && <p className="muted text-xs">{note}</p>}
      </figure>
    );
  }
  return (
    <figure className="card min-w-0 p-4">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <figcaption className="flex flex-wrap items-center gap-2 font-bold">{title}{badge && <Badge tone="info" dot>{badge}</Badge>}</figcaption>
          <p className="muted text-sm">{explain}</p>
        </div>
        {has && <button className="btn btn-ghost btn-sm shrink-0" onClick={() => setTable(!table)} aria-pressed={table}>
          {table ? <LineIcon size={16} aria-hidden /> : <Table2 size={16} aria-hidden />}<span className="sr-only sm:not-sr-only">{t("tableAlt")}</span></button>}
      </div>
      {summary && <p className="sr-only">{summary}</p>}
      <div className="mt-3 min-w-0">
        {!has ? <EmptyState inline title={t("noData")} /> : table ? (
          <div className="scroll-x max-h-72 overflow-y-auto" tabIndex={0} role="region" aria-label={title}><table className="w-full text-sm">
            <thead className="sticky top-0 bg-bg-2"><tr><th className="py-1 pr-3 text-left">{kind === "scatter" ? xUnit : t("time")}</th>{cols.map((c) => <th key={c.key} className="py-1 pl-3 text-right">{c.label}</th>)}</tr></thead>
            <tbody>{data.map((d, i) => <tr key={i} className="border-t border-line"><td className="whitespace-nowrap py-1 pr-3">{fx(d[xKey])}</td>
              {cols.map((c) => <td key={c.key} className="py-1 pl-3 text-right tabular-nums">{d[c.key] === null || d[c.key] === undefined ? "--" : f.number(Number(d[c.key]))}</td>)}</tr>)}</tbody>
          </table></div>
        ) : (
          // min-w-0 + width 100%: the SVG follows the card width and never forces it wider
          <div className="w-full min-w-0" style={{ height }} role="img" aria-label={`${title}. ${summary ?? explain}`}>
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>{chart}</ResponsiveContainer>
          </div>
        )}
      </div>
      {note && <p className="muted mt-1 text-xs">{note}</p>}
    </figure>
  );
}
