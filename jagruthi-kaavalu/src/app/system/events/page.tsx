import { getTranslations } from "next-intl/server";
import { requireSystemPageUser } from "@/lib/server/auth";
import { sysEvents } from "@/lib/server/system";
import { tutorialState } from "@/lib/server/queries";
import { Tour } from "@/components/Tour";
import { EventCharts } from "@/components/system/EventCharts";

export default async function EventsPage() {
  const user = (await requireSystemPageUser());
  const [t, e, done] = await Promise.all([getTranslations("sys"), sysEvents(user), tutorialState(user.id)]);
  const Table = ({ title, head, rows }: { title: string; head: string[]; rows: (string | number | null)[][] }) => (
    <section className="card overflow-x-auto p-4"><h2 className="mb-2 font-bold">{title}</h2>
      {rows.length === 0 ? <p className="muted">--</p> : <table className="w-full text-sm"><thead><tr>{head.map((h) => <th key={h} className="text-left">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-t border-line">{r.map((c, j) => <td key={j} className="py-1 tabular-nums">{c ?? "--"}</td>)}</tr>)}</tbody></table>}
    </section>
  );
  return (
    <div className="space-y-4" data-tour="sys_events-0">
      <h1 className="text-2xl font-bold sm:text-[1.75rem]">{t("events")}</h1>
      <div className="flex justify-end"><Tour tourKey="sys_events" completed={done.includes("sys_events")} /></div>
      <EventCharts perDay={e.perDay as never} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Table title={t("events7d")} head={["type", "sim", "count", t("warningDuration") + " (s)"]} rows={e.byType.map((r) => [r.type, r.is_simulation ? "yes" : "no", r.n, r.avg_s])} />
        <Table title={t("commandLatency")} head={["sim", "status", "count", "avg s", "p95 s"]} rows={e.commands.map((r) => [r.is_simulation ? "yes" : "no", r.status, r.n, r.avg_s, r.p95_s])} />
        <Table title={t("notifFailures")} head={["channel", "status", "count"]} rows={e.notifications.map((r) => [r.channel, r.status, r.n])} />
      </div>
    </div>
  );
}
