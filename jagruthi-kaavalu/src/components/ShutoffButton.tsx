"use client";
import { useMemo, useState } from "react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { toast } from "sonner";
import { AlertTriangle, Check, Info, Loader2, Power } from "lucide-react";
import { api, ApiError, newIdempotencyKey } from "@/lib/client/api";
import { useErrorText } from "./useErrorText";
import { useStatus } from "./StatusProvider";
import { commandStage, isFinalStage, STAGE_STEPS, stageTone, type CommandStage } from "@/lib/domain/command";
import { OPEN_COMMAND } from "@/lib/domain/status";
import { pastAt } from "@/lib/client/time";

/** Emergency shut-off REQUEST with an honest lifecycle (Phase 5).
 *  - One idempotency key per incident: repeated taps and taps by several family members converge on one
 *    command, and the button is disabled while a request is in progress.
 *  - With no connection nothing is sent and nothing is queued for later: the phone says so.
 *  - Only recorded command states are shown; a device report is never presented as the valve being off.
 *  - No extra confirmation step: the emergency action stays one tap away (unchanged since Phase 1). */
export function ShutoffButton({ big = false, label, showProgress = true }: { big?: boolean; label?: string; showProgress?: boolean }) {
  const t = useTranslations();
  const f = useFormatter();
  const now = useNow({ updateInterval: 15_000 });
  const errText = useErrorText();
  const { status, reload } = useStatus();
  const [busy, setBusy] = useState(false);
  const [offlineFailure, setOfflineFailure] = useState(false);
  const alertId = status?.activeLeak?.id ?? null;
  const key = useMemo(() => newIdempotencyKey(), [alertId]); // eslint-disable-line react-hooks/exhaustive-deps
  const device = status?.device;
  const cmd = status?.command;
  const open = !!cmd && OPEN_COMMAND.includes(cmd.status);
  const stage: CommandStage = commandStage(cmd?.status, { submitting: busy, offlineFailure });

  async function go() {
    if (!device || busy || open) return;
    setOfflineFailure(false);
    if (typeof navigator !== "undefined" && !navigator.onLine) { setOfflineFailure(true); return; }
    setBusy(true);
    try {
      await api("/api/commands/shutoff", { body: { deviceId: device.id, idempotencyKey: key, alertId } });
      await reload();
    } catch (e) {
      if (e instanceof ApiError && e.code === "NETWORK") setOfflineFailure(true);
      else toast.error(errText(e));
    } finally { setBusy(false); }
  }

  const simulated = device?.kind === "virtual" || device?.valveMode === "simulated";
  const notInstalled = device?.kind === "physical" && !device.valveValidated && !simulated;
  const tone = stageTone(stage);
  const ink = { info: "text-info", warn: "text-warn", danger: "text-danger", muted: "text-ink-2" }[tone];
  const showLifecycle = showProgress && (stage !== "idle");
  const reached = STAGE_STEPS.indexOf(stage);

  return (
    <div className="space-y-2.5">
      <button type="button" onClick={go} disabled={!device || busy || open} aria-describedby="shutoff-hint"
        className={`btn btn-danger btn-lg w-full ${big ? "min-h-16 tracking-wide" : "min-h-14"}`} data-testid="shutoff-button">
        {busy ? <Loader2 aria-hidden size={big ? 24 : 22} className="animate-spin" /> : <Power aria-hidden size={big ? 24 : 22} strokeWidth={2.4} />}
        {busy ? t("emergency.sending") : label ?? t("home.shutOff")}
      </button>
      {!device && <p className="muted text-center text-sm">{t("p5.cmd.noDevice")}</p>}
      {showLifecycle && (
        <div role="status" aria-live="polite" className="rounded-xl bg-surface p-3 text-sm" data-testid="command-stage" data-stage={stage}>
          <p className="eyebrow mb-1.5">{t("p5.cmd.title")}{cmd?.isSimulation && <> · {t("common.simulation")}</>}</p>
          {reached >= 0 ? (
            <ol className="space-y-1">
              {STAGE_STEPS.map((s, i) => (
                <li key={s} aria-current={i === reached ? "step" : undefined} className={`flex items-start gap-2 ${i <= reached ? "font-semibold text-ink" : "text-ink-2"}`}>
                  <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${i <= reached ? "border-accent bg-accent text-white" : "border-line-strong"}`} aria-hidden>
                    {i <= reached && <Check size={11} strokeWidth={3} />}
                  </span>
                  <span>{t(`p5.cmd.${s}`)}<span className="sr-only"> ({i < reached || (i === reached && isFinalStage(s)) ? t("p5.cmd.stepDone") : i === reached ? t("p5.cmd.stepNow") : t("p5.cmd.stepPending")})</span></span>
                </li>
              ))}
            </ol>
          ) : (
            <p className={`flex items-start gap-2 font-semibold ${ink}`}>
              {stage === "submitting" ? <Loader2 size={16} className="mt-0.5 shrink-0 animate-spin" aria-hidden /> : <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />}
              {t(`p5.cmd.${stage}`)}
            </p>
          )}
          {cmd && stage !== "not_sent_offline" && stage !== "submitting" && (
            <p className="muted mt-1.5 text-xs">{t("p5.cmd.requestedAt", { time: f.relativeTime(pastAt(cmd.requestedAt, now), now) })}</p>
          )}
          {open && <p className="muted mt-1 text-xs">{t("p5.cmd.inProgress")}</p>}
          {(stage === "failed" || stage === "expired" || stage === "unconfirmed" || stage === "not_sent_offline") &&
            <p className="mt-2 font-semibold text-danger">{t("p5.cmd.failedAction")}</p>}
          {stage === "device_reported" && cmd?.isSimulation && <p className="mt-2 font-semibold text-ink">{t("emergency.executedSim")}</p>}
          {stage === "device_reported" && !cmd?.isSimulation && <p className="mt-2 flex items-start gap-1.5 text-ink"><Info size={14} className="mt-0.5 shrink-0" aria-hidden />{t("p5.cmd.unverified")}</p>}
        </div>
      )}
      {showProgress && device && (simulated || notInstalled) && (
        <p className="muted flex items-start gap-1.5 text-xs"><Info size={13} className="mt-0.5 shrink-0" aria-hidden />{t(simulated ? "p5.cmd.simulated" : "p5.cmd.notInstalled")}</p>
      )}
    </div>
  );
}
