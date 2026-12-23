"use client";
import { useRouter, useSearchParams, usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
export function DevicePicker({ devices, value }: { devices: { id: string; serial: string; kind: string }[]; value: string | null }) {
  const t = useTranslations("sys");
  const router = useRouter(); const path = usePathname(); const sp = useSearchParams();
  return (
    // Phase 5.1: a native <select> is as wide as its longest option ("JK-LAB… (lab virtual device)" in
    // Kannada is wider than a phone), which widened the page and made mobile browsers zoom out. The label
    // wraps and the select never exceeds the available width; the open option list still shows full names.
    <label className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-sm"><span className="font-semibold">{t("selectDevice")}</span>
      <select className="input min-h-11 w-auto min-w-0 max-w-full" value={value ?? ""} onChange={(e) => { const p = new URLSearchParams(sp); p.set("device", e.target.value); router.push(`${path}?${p}`); }}>
        {devices.map((d) => <option key={d.id} value={d.id}>{d.serial} ({d.kind === "virtual" ? t("labDevice") : d.kind})</option>)}
      </select>
    </label>
  );
}
