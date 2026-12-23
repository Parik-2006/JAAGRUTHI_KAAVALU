import { getTranslations } from "next-intl/server";
import { requireSystemPageUser } from "@/lib/server/auth";
import { sysModels } from "@/lib/server/system";
import { tutorialState } from "@/lib/server/queries";
import { Tour } from "@/components/Tour";
import { AimlCharts } from "@/components/system/AimlCharts";
import { EmptyState } from "@/components/ui/EmptyState";
import { Badge } from "@/components/ui/Badge";

export default async function AimlPage() {
  const user = (await requireSystemPageUser());
  const [t, models, done] = await Promise.all([getTranslations("sys"), sysModels(user), tutorialState(user.id)]);
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold sm:text-[1.75rem]">{t("aiml")}</h1>
      <div className="flex justify-end"><Tour tourKey="sys_aiml" completed={done.includes("sys_aiml")} /></div>
      {models.length === 0 ? <div data-tour="sys_aiml-0"><EmptyState title={t("noModels")} /></div> : models.map((m, i) => (
        <section key={m.id} className="card space-y-3 p-4" data-tour={i === 0 ? "sys_aiml-0" : undefined}>
          <div className="flex flex-wrap items-center gap-2"><h2 className="text-lg font-bold">{m.name}</h2><Badge>{t("version")} {m.version}</Badge><Badge tone="info">{m.algorithm}</Badge></div>
          <dl className="grid gap-2 text-sm sm:grid-cols-3">
            <div><dt className="muted">{t("trainedOn")}</dt><dd>{String((m.provenance as Record<string, unknown>).dataset ?? "--")} · {String((m.provenance as Record<string, unknown>).rows ?? "--")} rows · {String((m.provenance as Record<string, unknown>).data_source ?? "")}</dd></div>
            <div><dt className="muted">{t("featuresTitle")}</dt><dd className="font-mono text-xs">{(m.features as string[]).join(", ")}</dd></div>
            <div><dt className="muted">Metrics</dt><dd className="font-mono text-xs">{JSON.stringify(m.metrics)}</dd></div>
          </dl>
          <AimlCharts predictions={m.predictions} algorithm={m.algorithm as string} />
          <p className="rounded-xl bg-warn-soft p-3 text-sm text-warn" data-tour={i === 0 ? "sys_aiml-1" : undefined}><b>{t("limitations")}:</b> {m.limitations as string}</p>
        </section>
      ))}
    </div>
  );
}
