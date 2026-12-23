"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { KeyRound, Plus } from "lucide-react";
import { api } from "@/lib/client/api";
import { useErrorText } from "@/components/useErrorText";
import { Field } from "@/components/ui/Field";

type Prov = { deviceId: string; serial: string; secret: string; pairingCode: string };

export function ProvisionForm() {
  const t = useTranslations("sys");
  const err = useErrorText();
  const router = useRouter();
  const [res, setRes] = useState<Prov | null>(null);
  return (
    <section className="card space-y-3 p-4">
      <h2 className="font-bold">{t("provision")}</h2>
      <form className="flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={async (e) => {
        e.preventDefault();
        try { setRes(await api<Prov>("/api/system/devices", { body: { name: String(new FormData(e.currentTarget).get("name")) } })); router.refresh(); } catch (x) { toast.error(err(x)); }
      }}>
        <div className="flex-1"><Field id="prov-name" name="name" label={t("provisionName")} defaultValue="Kitchen sensor" required maxLength={40} /></div>
        <button className="btn btn-primary"><Plus size={18} aria-hidden />{t("provision")}</button>
      </form>
      {res && (
        <div role="status" className="space-y-1 rounded-xl bg-warn-soft p-3 font-mono text-sm">
          <p className="font-sans font-semibold text-warn">{t("provisioned")}</p>
          <p>DEVICE_ID = {res.deviceId}</p><p>DEVICE_SECRET = {res.secret}</p>
          <p>serial = {res.serial} · {t("pairingCode")} = <b>{res.pairingCode}</b></p>
        </div>
      )}
    </section>
  );
}

export function RotateButton({ id }: { id: string }) {
  const t = useTranslations("sys");
  const [secret, setSecret] = useState<string | null>(null);
  return secret ? <code className="rounded bg-warn-soft px-2 py-1 text-xs">{secret}</code> : (
    <button className="btn btn-ghost min-h-11 px-2 text-sm" onClick={async () => setSecret((await api<{ secret: string }>(`/api/system/devices/${id}/rotate`, { body: {} })).secret)}>
      <KeyRound size={16} aria-hidden />{t("rotate")}</button>
  );
}
