import { getTranslations } from "next-intl/server";

/** Shown while a management page (analytics can take a moment for long periods) is rendered on
 *  the server. Placeholder blocks only: no numbers are shown until real data has arrived. */
export default async function ManageLoading() {
  const t = await getTranslations("an");
  return (
    <div className="space-y-4" aria-busy="true" aria-live="polite">
      <p className="sr-only" role="status">{t("loadingPage")}</p>
      <div className="card h-24 animate-pulse bg-surface motion-reduce:animate-none" aria-hidden />
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4" aria-hidden>
        {[0, 1, 2, 3].map((i) => <div key={i} className="card h-20 animate-pulse bg-surface motion-reduce:animate-none" />)}
      </div>
      <div className="card h-64 animate-pulse bg-surface motion-reduce:animate-none" aria-hidden />
    </div>
  );
}
