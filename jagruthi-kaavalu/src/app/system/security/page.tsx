import { redirect } from "next/navigation";
import { requireSystemPageUser } from "@/lib/server/auth";

/** Phase 4: the security audit view moved to Platform activity (platform events only; household
 *  activity and personal sign-in history stay with each household). Old links keep working. */
export default async function SecurityPage({ searchParams }: { searchParams: Promise<{ rejected?: string }> }) {
  await requireSystemPageUser();
  redirect((await searchParams).rejected === "1" ? "/system/activity?category=denied" : "/system/activity");
}
