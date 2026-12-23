import { getTranslations } from "next-intl/server";
import { requireSystemPageUser } from "@/lib/server/auth";
import { sysDevices } from "@/lib/server/system";
import { tutorialState } from "@/lib/server/queries";
import { Tour } from "@/components/Tour";
import { DevicePicker } from "@/components/system/DevicePicker";
import { LiveTelemetry } from "@/components/system/LiveTelemetry";
import { EmptyState } from "@/components/ui/EmptyState";

export default async function TelemetryPage({ searchParams }: { searchParams: Promise<{ device?: string }> }) {
  const user = (await requireSystemPageUser());
  const [t, all, done] = await Promise.all([getTranslations("sys"), sysDevices(user), tutorialState(user.id)]);
  const devices = all.filter((d) => d.kind === "physical" || !d.householdRef);
  const sel = (await searchParams).device ?? devices[0]?.id ?? null;
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold sm:text-[1.75rem]">{t("telemetry")}</h1>
      <div className="flex flex-wrap items-center gap-2">{devices.length > 0 && <DevicePicker devices={devices} value={sel} />}
        <span className="ml-auto"><Tour tourKey="sys_telemetry" completed={done.includes("sys_telemetry")} /></span></div>
      <p className="muted text-sm" data-tour="sys_telemetry-1">{t("adcNote")}</p>
      {sel ? <LiveTelemetry deviceId={sel} /> : <EmptyState title={t("noDevices")} />}
    </div>
  );
}
