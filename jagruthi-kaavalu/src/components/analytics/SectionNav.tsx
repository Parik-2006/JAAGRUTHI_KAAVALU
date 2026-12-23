import { getTranslations } from "next-intl/server";

/** Compact "On this page" jump links for long analytics pages. Plain anchors (no nested
 *  navigation); they wrap on phones instead of scrolling sideways. */
export async function SectionNav({ items }: { items: { id: string; label: string }[] }) {
  const t = await getTranslations("an");
  return (
    <nav aria-label={t("onThisPage")} className="card p-3 print:hidden" data-section-nav>
      <p className="eyebrow mb-1.5">{t("onThisPage")}</p>
      <ul className="flex flex-wrap gap-1.5">
        {items.map((i) => (
          <li key={i.id}><a href={`#${i.id}`} className="inline-flex min-h-11 items-center rounded-full border border-line bg-bg-2 px-3 text-sm font-semibold text-accent-strong hover:bg-surface">{i.label}</a></li>
        ))}
      </ul>
    </nav>
  );
}
