import { getTranslations } from "next-intl/server";
import { Download } from "lucide-react";

const DATASETS = ["readings", "alerts", "availability", "notifications", "commands", "activity"] as const;

/** CSV downloads for the selected period. Each request is re-authorised on the server; files are
 *  generated on demand, never stored, and never given a shareable link. */
export async function ExportLinks({ query }: { query: string }) {
  const t = await getTranslations("an");
  return (
    <div>
      <h3 className="font-semibold">{t("exportTitle")}</h3>
      <p className="muted text-sm">{t("exportExplain")}</p>
      <ul className="mt-2 flex flex-wrap gap-2">
        {DATASETS.map((d) => (
          <li key={d}><a className="btn btn-secondary btn-sm" href={`/api/household/export/${d}?${query}`} download><Download size={15} aria-hidden />{t(`export_${d}`)}</a></li>
        ))}
      </ul>
    </div>
  );
}
