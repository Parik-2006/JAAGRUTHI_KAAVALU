"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Ban, KeyRound, QrCode } from "lucide-react";
import { api } from "@/lib/client/api";
import { useErrorText } from "@/components/useErrorText";
import { Confirm } from "@/components/ui/Dialog";

/** Administrative actions for one device. Secrets and pairing codes are shown once, in this
 *  component's memory only (never in the URL, storage or logs), and disappear on navigation. */
export function DeviceActions({ id, paired, physical, revoked }: { id: string; paired: boolean; physical: boolean; revoked: boolean }) {
  const t = useTranslations("plat.dev");
  const err = useErrorText();
  const router = useRouter();
  const [ask, setAsk] = useState<null | "rotate" | "revoke" | "pairing">(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  if (!physical || revoked) return <p className="muted text-sm">{t("noValve")}</p>;
  const run = async (what: "rotate" | "revoke" | "pairing") => {
    try {
      if (what === "rotate") setSecret((await api<{ secret: string }>(`/api/system/devices/${id}/rotate`, { body: { confirmPaired: paired } })).secret);
      if (what === "pairing") setCode((await api<{ pairingCode: string }>(`/api/system/devices/${id}/pairing-code`, { body: {} })).pairingCode);
      if (what === "revoke") { await api(`/api/system/devices/${id}/decommission`, { body: {} }); toast.success(t("done")); }
      router.refresh();
    } catch (x) { toast.error(err(x)); }
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-secondary min-h-11" onClick={() => setAsk("rotate")}><KeyRound size={18} aria-hidden />{t("rotate")}</button>
        {!paired && <button type="button" className="btn btn-secondary min-h-11" onClick={() => setAsk("pairing")}><QrCode size={18} aria-hidden />{t("pairing")}</button>}
        {!paired && <button type="button" className="btn btn-secondary min-h-11 text-danger" onClick={() => setAsk("revoke")}><Ban size={18} aria-hidden />{t("revoke")}</button>}
      </div>
      {paired && <p className="muted text-sm">{t("pairedNoRevoke")}</p>}
      {secret && (
        <div role="status" className="rounded-card bg-warn-soft p-3 text-sm">
          <p className="font-semibold text-warn">{t("secretOnce")}</p>
          <p className="mt-1 break-all font-mono">DEVICE_SECRET = {secret}</p>
        </div>
      )}
      {code && (
        <div role="status" className="rounded-card bg-accent-soft p-3 text-sm">
          <p className="font-semibold">{t("pairingIssued")}</p><p className="mt-1 font-mono text-lg font-bold tracking-widest">{code}</p>
        </div>
      )}
      <p className="muted text-sm">{t("noValve")}</p>
      <Confirm open={ask === "rotate"} onOpenChange={(o) => !o && setAsk(null)} title={t("rotate")} body={paired ? t("rotatePaired") : t("rotateBody")}
        confirmLabel={t("confirm")} cancelLabel={t("cancel")} danger={paired} onConfirm={() => run("rotate")} />
      <Confirm open={ask === "pairing"} onOpenChange={(o) => !o && setAsk(null)} title={t("pairing")} body={t("pairingBody")}
        confirmLabel={t("confirm")} cancelLabel={t("cancel")} onConfirm={() => run("pairing")} />
      <Confirm open={ask === "revoke"} onOpenChange={(o) => !o && setAsk(null)} title={t("revoke")} body={t("revokeBody")}
        confirmLabel={t("confirm")} cancelLabel={t("cancel")} danger onConfirm={() => run("revoke")} />
    </div>
  );
}
