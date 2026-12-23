"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { CheckCircle2, Copy, Cpu, KeyRound, ShieldAlert, Usb } from "lucide-react";
import { api } from "@/lib/client/api";
import { useErrorText } from "@/components/useErrorText";
import { Field } from "@/components/ui/Field";

export type Registered = { deviceId: string; serial: string; secret: string };

const envFile = (r: Registered) => `JK_DEVICE_ID=${r.deviceId}\nJK_DEVICE_SECRET=${r.secret}\nJK_SERIAL_PORT=COM10\n`;

function Code({ children }: { children: string }) {
  return <code className="rounded bg-bg-2 px-1.5 py-0.5 font-mono text-[0.85em]">{children}</code>;
}

/** The laptop-side steps (USB bridge on COM10). Shown after registration and while a paired unit
 *  has not sent its first reading. */
export function BridgeSteps() {
  const t = useTranslations("setup");
  const steps = [
    t.rich("stepEnv", { file: () => <Code>.env.device.local</Code>, dir: () => <Code>jagruthi-kaavalu</Code> }),
    t.rich("stepFlash", { sketch: () => <Code>firmware/jk_live_usb/jk_live_usb.ino</Code> }),
    t("stepCloseMonitor"),
    t.rich("stepBridge", { cmd: () => <Code>npm run bridge</Code> }),
    t.rich("stepCalibrate", { key: () => <Code>B</Code> }),
  ];
  return (
    <ol className="list-decimal space-y-1.5 pl-5 text-sm leading-relaxed">
      {steps.map((s, i) => <li key={i}>{s}</li>)}
    </ol>
  );
}

/** Household administrator: register and pair a new ESP32 for this household (one step, no console). */
export function DeviceSetup({ onRegistered }: { onRegistered: (r: Registered) => void }) {
  const t = useTranslations("setup");
  const err = useErrorText();
  const [busy, setBusy] = useState(false);
  return (
    <section className="card space-y-3 p-5" aria-labelledby="setup-h">
      <h2 id="setup-h" className="flex items-center gap-2 text-lg font-semibold"><Cpu size={20} aria-hidden />{t("title")}</h2>
      <p className="muted text-sm leading-relaxed">{t("intro")}</p>
      <ol className="grid gap-2 text-sm sm:grid-cols-3">
        <li className="card-flat p-3"><b className="block">1. {t("overviewRegister")}</b><span className="muted">{t("overviewRegisterBody")}</span></li>
        <li className="card-flat p-3"><b className="block">2. {t("overviewConfigure")}</b><span className="muted">{t("overviewConfigureBody")}</span></li>
        <li className="card-flat p-3"><b className="block">3. {t("overviewConnect")}</b><span className="muted">{t("overviewConnectBody")}</span></li>
      </ol>
      <form className="flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        try {
          const name = String(new FormData(e.currentTarget).get("name"));
          onRegistered(await api<Registered>("/api/household/devices/register", { body: { name } }));
        } catch (x) { toast.error(err(x)); } finally { setBusy(false); }
      }}>
        <div className="flex-1"><Field id="setup-name" name="name" label={t("name")} defaultValue={t("defaultName")} required maxLength={40} /></div>
        <button className="btn btn-primary" disabled={busy} aria-busy={busy}><KeyRound size={18} aria-hidden />{t("register")}</button>
      </form>
      <p className="muted text-xs">{t("registerNote")}</p>
    </section>
  );
}

/** One-time credentials. Kept by the parent outside any "no device" branch, so it stays on screen after
 *  the device becomes paired, until the administrator confirms the secret was saved. */
export function DeviceCredentials({ r, onDone }: { r: Registered; onDone: () => void }) {
  const t = useTranslations("setup");
  const text = envFile(r);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); toast.success(t("copied")); } catch { toast.error(t("copyFailed")); }
  };
  return (
    <section role="status" className="card space-y-3 border-warn/40 p-5" aria-labelledby="creds-h">
      <h2 id="creds-h" className="flex items-center gap-2 text-lg font-semibold"><CheckCircle2 size={20} className="text-accent" aria-hidden />{t("registeredTitle", { serial: r.serial })}</h2>
      <p className="flex items-start gap-2 rounded-xl bg-warn-soft p-3 text-sm font-semibold text-warn"><ShieldAlert size={18} className="mt-0.5 shrink-0" aria-hidden />{t("onceWarning")}</p>
      <div>
        <p className="mb-1 text-sm font-semibold">{t.rich("envTitle", { file: () => <Code>.env.device.local</Code> })}</p>
        <pre className="overflow-x-auto rounded-xl bg-bg-2 p-3 font-mono text-xs leading-relaxed sm:text-sm">{text}</pre>
        <button type="button" className="btn btn-secondary btn-sm mt-2" onClick={copy}><Copy size={16} aria-hidden />{t("copy")}</button>
      </div>
      <div>
        <p className="mb-1 flex items-center gap-2 text-sm font-semibold"><Usb size={16} aria-hidden />{t("nextTitle")}</p>
        <BridgeSteps />
        <p className="muted mt-2 text-xs">{t("alreadyPaired")}</p>
      </div>
      <button type="button" className="btn btn-primary" onClick={onDone}>{t("saved")}</button>
    </section>
  );
}
