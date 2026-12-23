import { getTranslations } from "next-intl/server";
import { requireHouseholdAdminPage } from "@/lib/server/auth";
import { familyData, tutorialState } from "@/lib/server/queries";
import { Tour } from "@/components/Tour";
import { FamilyClient } from "@/components/manage/FamilyClient";
import { SeatMeter } from "@/components/manage/SeatMeter";

export default async function FamilyPage() {
  const user = await requireHouseholdAdminPage();
  const [t, data, done] = await Promise.all([getTranslations("family"), familyData(user as never), tutorialState(user.id)]);
  const admin = data.members.find((m) => m.role === "admin");
  return (
    <div className="space-y-5">
      <section className="card p-4 sm:p-5" aria-labelledby="seats-h">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 id="seats-h" className="section-title">{t("seatsTitle")}</h2>
          <Tour tourKey="family" completed={done.includes("family")} />
        </div>
        <SeatMeter seats={data.seats} adminName={admin?.name} />
      </section>
      <FamilyClient data={data} meId={user.id} isAdmin={user.membership?.role === "admin"} />
    </div>
  );
}
