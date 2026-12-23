import { requirePageUser } from "@/lib/server/auth";
import { incomingTransfer, tutorialState } from "@/lib/server/queries";
import { HomeView } from "@/components/household/HomeView";
import { TransferOffer } from "@/components/household/TransferOffer";
import { Tour } from "@/components/Tour";

export default async function HomePage() {
  const user = (await requirePageUser());
  const [done, offer] = await Promise.all([
    tutorialState(user.id),
    user.membership?.role === "member" ? incomingTransfer(user as never) : Promise.resolve(null),
  ]);
  return (
    <>
      <HomeView isAdmin={user.membership?.role === "admin"} tour={<Tour tourKey="home" completed={done.includes("home")} />} />
      {/* Below the dashboard: safety status and the emergency shut-off always come first. */}
      {offer && <div className="mt-4"><TransferOffer offer={offer} /></div>}
    </>
  );
}
