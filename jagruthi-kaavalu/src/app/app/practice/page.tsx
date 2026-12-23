import { getTranslations } from "next-intl/server";
import { FlaskConical } from "lucide-react";
import { requirePageUser } from "@/lib/server/auth";
import { deviceList, tutorialState } from "@/lib/server/queries";
import { PageHeader } from "@/components/PageHeader";
import { PracticeClient } from "@/components/household/PracticeClient";
import { PracticeGuide } from "@/components/practice/PracticeGuide";
import { Tour } from "@/components/Tour";
import { EmptyState } from "@/components/ui/EmptyState";
import { PRACTICE_SCENARIOS } from "@/simulation/scenarios";

/** Practice (Phase 5): a permanent "nothing here is real" banner, six guided fictional scenarios
 *  (client-side only), and the existing virtual-device missions below them. */
export default async function PracticePage() {
  const user = (await requirePageUser());
  const [t, p, devices, done] = await Promise.all([getTranslations("practice"), getTranslations("p5.practice"), deviceList(user as never), tutorialState(user.id)]);
  const virtual = devices.find((d) => d.kind === "virtual");
  return (
    <>
      <PageHeader title={t("title")} tour={<Tour tourKey="practice" completed={done.includes("practice")} />} />
      <p className="notice notice-info mb-4" role="note" data-tour="practice-0" data-testid="practice-banner"><FlaskConical size={18} className="mt-0.5 shrink-0" aria-hidden />{p("banner")}</p>
      <section aria-labelledby="guided-h" className="mb-6">
        <h2 id="guided-h" className="section-title mb-3">{p("guidedTitle")}</h2>
        <PracticeGuide initialDone={done.filter((k) => k.startsWith("practice."))} />
      </section>
      <section aria-labelledby="virtual-h" data-tour="practice-2">
        <h2 id="virtual-h" className="section-title mb-1">{p("virtualTitle")}</h2>
        <p className="muted mb-4">{t("body")}</p>
        {virtual ? <PracticeClient missions={PRACTICE_SCENARIOS} /> : <EmptyState title={t("needsVirtual")} />}
      </section>
    </>
  );
}
