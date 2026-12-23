import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/server/auth";

export const dynamic = "force-dynamic";

/** A4 platform report: no application header or navigation. System administrators only (the page
 *  guards itself too, because layouts and pages render concurrently). */
export default async function PlatformReportLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/auth/login?next=/system/reports");
  if (user.systemRole !== "system_admin") redirect("/app");
  return <main id="main" className="print-root">{children}</main>;
}
