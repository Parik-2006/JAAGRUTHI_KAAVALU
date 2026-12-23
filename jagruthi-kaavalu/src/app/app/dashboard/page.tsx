import { requirePageUser } from "@/lib/server/auth";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/PageHeader";
import { LiveDashboard } from "@/components/household/LiveDashboard";

export const dynamic = "force-dynamic";

/** Live hardware dashboard: the household's physical sensor unit, read through the household's own data. */
export default async function DashboardPage() {
  const user = await requirePageUser();
  const t = await getTranslations("live");
  return (
    <>
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      <LiveDashboard isAdmin={user.membership?.role === "admin"} />
    </>
  );
}
