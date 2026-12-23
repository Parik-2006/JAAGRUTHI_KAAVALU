import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { requireHouseholdAdminPage } from "@/lib/server/auth";
import { asUser } from "@/lib/server/db";
import { deviceList, tutorialState } from "@/lib/server/queries";
import { analyticsFromSearchParams, type PageSearchParams } from "@/lib/server/analytics/page";
import { Tour } from "@/components/Tour";
import { DeviceClient } from "@/components/manage/DeviceClient";
import { PeriodBar } from "@/components/analytics/PeriodBar";
import { RangeErrorState } from "@/components/analytics/RangeErrorState";
import { CommandsSection, DeviceHealth, PracticeBanner } from "@/components/analytics/Sections";

/** Device dashboard: identity and management (existing controls), communication health, latest
 *  readings, command history and troubleshooting. No new device controls are added here. */
export default async function DevicePage({ searchParams }: { searchParams: PageSearchParams }) {
  const user = await requireHouseholdAdminPage();
  const [devices, done, t, consent, res] = await Promise.all([deviceList(user as never), tutorialState(user.id), getTranslations("device"),
    asUser(user.id, (tx) => tx`select research_consent from public.households where id = ${user.membership.householdId}`),
    analyticsFromSearchParams(user, await searchParams)]);
  return (
    <div className="space-y-5">
      <div className="flex justify-end"><Tour tourKey="device" completed={done.includes("device")} /></div>
      <DeviceClient devices={devices} consent={!!consent[0]?.research_consent} />
      {!res.ok ? <RangeErrorState code={res.error} /> : devices.length > 0 && (
        <>
          <Suspense><PeriodBar range={res.data.range.preset} from={res.data.range.from} to={res.data.range.to} source={res.data.source}
            available={res.data.available} latest={res.data.sensor.summary?.lastReadingAt ?? null} /></Suspense>
          {res.data.source === "practice" && <PracticeBanner />}
          <DeviceHealth a={res.data} />
          <CommandsSection a={res.data} />
        </>
      )}
      <p className="muted text-sm">{t("valveNote")}</p>
    </div>
  );
}
