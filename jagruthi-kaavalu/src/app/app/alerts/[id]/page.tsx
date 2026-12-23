import { notFound } from "next/navigation";
import { requirePageUser } from "@/lib/server/auth";
import { incidentDetail } from "@/lib/server/services/incidents";
import { IncidentDetailView } from "@/components/household/IncidentDetailView";
import { AppError } from "@/lib/server/errors";

/** One incident of the member's own household: summary, family responses and the RECORDED timeline.
 *  Another household's id (or a malformed one) is a 404, never a leak of existence. */
export default async function IncidentPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  try {
    const data = await incidentDetail(user as never, id);
    return <IncidentDetailView initial={data} />;
  } catch (e) {
    if (e instanceof AppError && (e.status === 404 || e.status === 403)) notFound();
    if ((e as { code?: string }).code === "22P02") notFound();
    throw e;
  }
}
