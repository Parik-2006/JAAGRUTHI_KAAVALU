"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Cpu, FlaskConical, Pencil } from "lucide-react";
import { api } from "@/lib/client/api";
import { useErrorText } from "@/components/useErrorText";
import { Confirm, Dialog } from "@/components/ui/Dialog";
import { Badge } from "@/components/ui/Badge";
import { Field } from "@/components/ui/Field";
import { EmptyState } from "@/components/ui/EmptyState";
import { DeviceCredentials, DeviceSetup, type Registered } from "@/components/household/DeviceSetup";

type Dev = { id: string; serial: string; name: string; kind: "physical" | "virtual"; firmware: string | null; pairedAt: string | null; lastSeenAt: string | null; online: boolean; health: string };

export function DeviceClient({ devices, consent }: { devices: Dev[]; consent: boolean }) {
  const t = useTranslations();
  const f = useFormatter();
  const err = useErrorText();
  const router = useRouter();
  const [rename, setRename] = useState<Dev | null>(null);
  const [unpair, setUnpair] = useState<Dev | null>(null);
  // one-time credentials: kept here so the panel survives the refresh that shows the newly paired device
  const [creds, setCreds] = useState<Registered | null>(null);
  const act = async (fn: () => Promise<unknown>, ok?: string) => { try { await fn(); if (ok) toast.success(ok); router.refresh(); } catch (e) { toast.error(err(e)); } };
  const hasPhysical = devices.some((d) => d.kind === "physical"), hasVirtual = devices.some((d) => d.kind === "virtual");
  return (
    <>
      {creds && <DeviceCredentials r={creds} onDone={() => setCreds(null)} />}
      {!hasPhysical && !creds && <DeviceSetup onRegistered={(r) => { setCreds(r); router.refresh(); }} />}
      <div data-tour="device-0" className="space-y-3">
        {devices.length === 0 && <EmptyState title={t("device.none")} icon={<Cpu size={28} />} />}
        {devices.map((d) => (
          <section key={d.id} className="card p-4">
            <div className="flex flex-wrap items-center gap-2">
              {d.kind === "virtual" ? <FlaskConical className="text-info" aria-hidden /> : <Cpu className="text-accent" aria-hidden />}
              <h2 className="text-lg font-bold">{d.name}</h2>
              {d.kind === "virtual" && <Badge tone="info">{t("device.virtual")}</Badge>}
              <Badge tone={d.online ? "ok" : "warn"}>{d.online ? t("home.online") : t("home.offline")}</Badge>
              <button className="btn btn-ghost ml-auto min-h-11 px-2 text-sm" onClick={() => setRename(d)}><Pencil size={16} aria-hidden />{t("device.rename")}</button>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              <div><dt className="muted">{t("device.serial")}</dt><dd className="font-mono">{d.serial}</dd></div>
              <div><dt className="muted">{t("device.firmware")}</dt><dd>{d.firmware ?? "--"}</dd></div>
              <div><dt className="muted">{t("device.lastContact")}</dt><dd>{d.lastSeenAt ? f.relativeTime(new Date(d.lastSeenAt)) : t("common.never")}</dd></div>
              <div><dt className="muted">{t("device.health")}</dt><dd>{t(d.health === "good" ? "device.healthGood" : d.health === "fault" ? "device.healthFault" : "device.healthUnknown")}</dd></div>
              <div className="col-span-2"><dt className="muted">{t("device.pairing")}</dt><dd>{d.pairedAt ? t("device.pairedOn", { date: f.dateTime(new Date(d.pairedAt), { dateStyle: "medium" }) }) : "--"}</dd></div>
            </dl>
            <button className="btn btn-secondary mt-3 min-h-11 text-sm" onClick={() => setUnpair(d)}>{t("device.replace")}</button>
            {d.kind === "physical" && <p className="muted mt-2 text-xs">{t("setup.lostSecret")}</p>}
          </section>
        ))}
      </div>
      <div data-tour="device-1" className="grid gap-3 sm:grid-cols-2">
        {!hasPhysical && (
          <form className="card space-y-2 p-4" onSubmit={(e) => { e.preventDefault(); const code = String(new FormData(e.currentTarget).get("code")); act(() => api("/api/household/devices/pair", { body: { code } }), t("onboarding.paired")); }}>
            <h2 className="font-bold">{t("device.addPhysical")}</h2>
            <p className="muted text-sm">{t("setup.haveCode")}</p>
            <Field id="pair-code" name="code" label={t("onboarding.pairingCode")} required autoComplete="off" className="input font-mono uppercase tracking-[0.3em]" />
            <button className="btn btn-primary w-full">{t("onboarding.pair")}</button>
          </form>
        )}
        {!hasVirtual && (
          <div className="card space-y-2 p-4"><h2 className="font-bold">{t("device.addVirtual")}</h2><p className="muted text-sm">{t("onboarding.virtualBody")}</p>
            <button className="btn btn-secondary w-full" onClick={() => act(() => api("/api/household/devices/virtual", { body: {} }))}>{t("onboarding.useVirtual")}</button></div>
        )}
      </div>
      <label className="card flex items-start gap-3 p-4 text-sm">
        <input type="checkbox" className="mt-1 h-5 w-5 accent-[var(--accent)]" defaultChecked={consent} onChange={(e) => act(() => api("/api/household/consent", { body: { consent: e.target.checked } }))} />
        <span>{t("device.consent")}</span>
      </label>
      <Dialog open={!!rename} onOpenChange={(o) => !o && setRename(null)} title={t("device.rename")} closeLabel={t("common.close")}>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); const name = String(new FormData(e.currentTarget).get("name")); act(() => api(`/api/household/devices/${rename!.id}`, { method: "PATCH", body: { name } })); setRename(null); }}>
          <Field id="dev-name" name="name" label={t("device.name")} defaultValue={rename?.name} required maxLength={40} />
          <button className="btn btn-primary w-full">{t("common.save")}</button>
        </form>
      </Dialog>
      <Confirm open={!!unpair} onOpenChange={(o) => !o && setUnpair(null)} danger title={t("device.replace")} body={t("device.replaceConfirm")}
        confirmLabel={t("common.confirm")} cancelLabel={t("common.cancel")} onConfirm={() => unpair && act(() => api(`/api/household/devices/${unpair.id}`, { method: "DELETE" }))} />
    </>
  );
}
