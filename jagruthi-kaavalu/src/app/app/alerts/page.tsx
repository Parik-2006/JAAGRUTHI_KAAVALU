import { getTranslations } from "next-intl/server";
import { requirePageUser } from "@/lib/server/auth";
import { alertsList, tutorialState } from "@/lib/server/queries";
import { AlertsView } from "@/components/household/AlertsView";
import { PageHeader } from "@/components/PageHeader";
import { Tour } from "@/components/Tour";

export default async function AlertsPage() {
  const user = (await requirePageUser());
  const [data, done, t] = await Promise.all([alertsList(user as never), tutorialState(user.id), getTranslations("alerts")]);
  return (
    <>
      <PageHeader title={t("title")} tour={<Tour tourKey="alerts" completed={done.includes("alerts")} />} />
      <AlertsView initial={data} />
    </>
  );
}
