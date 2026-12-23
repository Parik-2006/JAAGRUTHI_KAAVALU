import { BrandLogo } from "@/components/branding/BrandLogo";
import { OfflineGuide, type OfflineText } from "@/components/offline/OfflineGuide";
import en from "@/messages/en.json";
import kn from "@/messages/kn.json";
import hi from "@/messages/hi.json";

export const dynamic = "force-static";

const pick = (m: typeof en): OfflineText => ({
  title: m.p5.offline.title, noLive: m.p5.offline.noLive, leaveFirstTitle: m.p5.help.leaveFirstTitle, leaveFirst: m.p5.help.leaveFirst,
  leakTitle: m.help.leakTitle, steps: m.help.leakSteps,
  numbers: [{ n: "1906", label: m.help.lpg }, { n: "112", label: m.help.emergency }, { n: "101", label: m.help.fire }, { n: "108", label: m.help.ambulance }],
  retry: m.p5.offline.retry, language: m.p5.offline.language, sources: m.p5.help.sources, prototype: m.meta.prototype,
});

/** Offline shell, precached by the service worker (Phase 5: English, Kannada and Hindi embedded; the
 *  language follows the app's language cookie). Shows the safety steps and numbers, which matter most when
 *  the network is down, and never any device status. */
export default function Offline() {
  return (
    <main id="main" className="mx-auto max-w-md space-y-4 p-5" style={{ paddingTop: "calc(var(--safe-top) + 1.25rem)", paddingBottom: "calc(var(--safe-bottom) + 1.25rem)" }}>
      <div className="flex justify-center"><BrandLogo size={88} /></div>
      <OfflineGuide text={{ en: pick(en), kn: pick(kn as typeof en), hi: pick(hi as typeof en) }} />
    </main>
  );
}
