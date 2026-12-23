import { getFormatter, getTranslations } from "next-intl/server";
import { requireSystemPageUser } from "@/lib/server/auth";
import { researchSummary } from "@/lib/server/platform";
import { tutorialState } from "@/lib/server/queries";
import { parseRange } from "@/lib/domain/analytics";
import { ChartCard } from "@/components/charts/ChartCard";
import { CHART_COLORS } from "@/components/charts/colors";
import { KV, PageHead, PeriodLinks, Section, Stat, Unavailable } from "@/components/system/Platform";
import { ResearchExport } from "@/components/system/ResearchExport";

export const dynamic = "force-dynamic";

export default async function ResearchPage({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  const user = await requireSystemPageUser();
  const sp = await searchParams;
  const key = ["24h", "7d", "30d"].includes(sp.range ?? "") ? sp.range! : "30d";
  const pr = parseRange({ range: key });
  if (!pr.ok) throw new Error("range");
  const [t, f, done, s] = await Promise.all([getTranslations("plat"), getFormatter(), tutorialState(user.id), researchSummary(user, pr.value).catch(() => null)]);
  const pct = (v: number | null) => (v === null ? t("unavailable") : `${f.number(v)} %`);
  const when = (iso: string | null) => (iso ? f.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }) : "--");
  return (
    <div className="space-y-5">
      <PageHead title={t("nav.research")} intro={t("rs.intro")} tourKey="plat_research" tourDone={done.includes("plat_research")} />
      <PeriodLinks path="/system/research" current={key} />
      <p className="card p-4 text-sm" data-tour="plat_research-0">{t("rs.consentRule")}</p>
      {!s ? <Unavailable /> : (
        <>
          <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
            <Stat label={t("rs.consenting")} value={f.number(Number(s.households.consenting))} />
            <Stat label={t("rs.notConsenting")} value={f.number(Number(s.households.notConsenting))} />
            <Stat label={t("rs.archived")} value={f.number(Number(s.households.archived))} />
            <Stat label={t("rs.demonstration")} value={f.number(Number(s.households.demonstration))} />
          </div>
          <div className="grid gap-4 xl:grid-cols-2">
            <div data-tour="plat_research-1">
              <ChartCard title={t("rs.composition")} explain={t("rs.compExplain")} kind="bar" xKey="label" xFormat="raw" integer unit={t("dev.readings")}
                series={[{ key: "n", label: t("dev.readings"), color: CHART_COLORS.a }]}
                data={[
                  { label: t("rs.src.eligible"), n: Number(s.eligible.readings) - Number(s.eligible.deviceTest) }, { label: t("rs.src.deviceTest"), n: Number(s.eligible.deviceTest) },
                  { label: t("rs.src.notEligible"), n: Number(s.notEligible.readings) - Number(s.notEligible.demonstrationReadings) },
                  { label: t("rs.src.demo"), n: Number(s.notEligible.demonstrationReadings) }, { label: t("rs.src.lab"), n: Number(s.lab.readings) },
                  { label: t("rs.src.practice"), n: Number(s.practiceReadings) },
                ]} />
            </div>
            <Section title={t("rs.quality")}>
              <KV items={[
                [t("rs.validGas"), pct(s.quality.validGasPct)], [t("rs.validEnv"), pct(s.quality.validEnvPct)], [t("rs.deviceTestShare"), pct(s.quality.deviceTestPct)],
                [t("rs.devices"), f.number(Number(s.eligible.devices))], [t("rs.hours"), f.number(Number(s.eligible.hours))],
                [t("rs.span"), s.eligible.first ? `${when(s.eligible.first)} – ${when(s.eligible.last)}` : t("none")],
              ]} />
              {Number(s.pendingHours) > 0 && <p className="muted mt-2 text-sm">{t("rs.pending", { n: Number(s.pendingHours) })}</p>}
            </Section>
          </div>
          <div className="grid gap-4 xl:grid-cols-2">
            <Section title={t("rs.export")} tour="plat_research-2"><ResearchExport range={key} /></Section>
            <Section title={t("rs.history")}>
              {s.exports.length === 0 ? <p className="muted text-sm">{t("rs.noExports")}</p> : (
                <ul className="divide-y divide-line text-sm">
                  {s.exports.map((e) => (
                    <li key={e.id} className="py-2">
                      <p className="font-medium">{when(e.created_at)} · {e.dataset ?? "lab_session"} · {f.number(e.row_count)} {t("rs.col.rows")}</p>
                      {e.purpose && <p className="muted [overflow-wrap:anywhere]">{e.purpose}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </div>
        </>
      )}
      <ul className="muted list-disc space-y-1 pl-5 text-sm"><li>{t("rs.reid")}</li><li>{t("rs.noSim")}</li></ul>
    </div>
  );
}
