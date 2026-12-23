import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getCurrentUser } from "@/lib/server/auth";
import { Tabs } from "@/components/Tabs";

export default async function ManageLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (user?.membership?.role !== "admin") redirect("/app");
  const t = await getTranslations("manage");
  return (
    <div>
      <h1 className="mb-4 text-2xl font-bold sm:text-[1.75rem] print:hidden">{t("title")}</h1>
      <Tabs tourId="manage-1" items={[
        { href: "/app/manage", label: t("overview") }, { href: "/app/manage/family", label: t("family") },
        { href: "/app/manage/device", label: t("device") }, { href: "/app/manage/analytics", label: t("analytics") },
        { href: "/app/manage/activity", label: t("activity") }, { href: "/app/manage/reports", label: t("reports") },
      ]} />
      <div className="mt-4 print:mt-0">{children}</div>
    </div>
  );
}
