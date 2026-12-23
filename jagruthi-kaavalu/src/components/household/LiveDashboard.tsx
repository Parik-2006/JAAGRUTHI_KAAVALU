"use client";
import Link from "next/link";
import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Activity, AlertTriangle, BookOpenCheck, Bell, Cpu, Droplets, Eye, EyeOff, FlaskConical, Flame, Thermometer, Volume2, VolumeX, Wind, WifiOff } from "lucide-react";
import { useLiveTelemetry } from "@/hooks/useLiveTelemetry";
import { useStatus } from "@/components/StatusProvider";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { CHART_COLORS } from "@/components/charts/colors";
import {
  baselineReady, chartPoints, classify, connectionState, deviceState, ledView,
  type ChartPoint, type Connection, type LedView, type LiveReading,
} from "@/lib/domain/live-telemetry";
import type { LiveDevice } from "@/lib/server/live";
import { BridgeSteps, DeviceCredentials, DeviceSetup, type Registered } from "./DeviceSetup";

const WINDOWS = [1, 5, 15] as const;
type WindowMin = (typeof WINDOWS)[number];
const KNOWN_STATUS = ["SIMULATED_GAS_LEAKAGE", "GAS_SENSOR_WARNING", "EXPERIMENTAL_ANOMALY", "EXPERIMENTAL_SELF_TEST", "EXPERIMENTAL_SELF_TEST", "CALIBRATING", "CALIBRATION_FAILED", "WAITING_FOR_BASELINE", "BELOW_TEST_THRESHOLDS"];

/** Live hardware dashboard: only values the physical device reported and the server stored. A reading
 *  that is not current is labelled as last reported, and indicator states become UNKNOWN. */
export function LiveDashboard({ isAdmin }: { isAdmin: boolean }) {
  // The one-time credentials live here, outside the "no device" branch below: the next poll after a
  // successful registration returns the (now paired) device, and the panel must not disappear with it.
  const [creds, setCreds] = useState<Registered | null>(null);
  return (
    <div className="space-y-4">
      {creds && <DeviceCredentials r={creds} onDone={() => setCreds(null)} />}
      <LiveView isAdmin={isAdmin} onRegistered={setCreds} registering={!!creds} />
    </div>
  );
}

function LiveView({ isAdmin, onRegistered, registering }: { isAdmin: boolean; onRegistered: (r: Registered) => void; registering: boolean }) {
  const t = useTranslations("live");
  const live = useLiveTelemetry(2000);
  const { status: household } = useStatus();
  const [win, setWin] = useState<WindowMin>(5);

  // A slow clock (server time estimate) for ages and the disconnection check between polls.
  const [clock, setClock] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setClock(Date.now());
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);
  const serverNow = clock === null ? null : clock + live.offset;

  const snap = live.snap;
  const device = snap?.device ?? null;
  const latest = snap?.latest ?? null;
  const interval = device?.sampleIntervalMs ?? 2500;
  const appDown = !!live.error && (live.lastOk === null || (clock ?? 0) - live.lastOk > 10_000);
  const conn: Connection = !latest ? "never" : serverNow === null ? "connected"
    : appDown ? "disconnected" : connectionState(latest.receivedAt, serverNow, interval);
  const dState = deviceState(conn, latest);

  // Recent readings (≈ 5 minutes) for the experimental classification.
  const recent = useMemo(() => {
    const end = live.serverAt ?? 0;
    return live.readings.filter((r) => Date.parse(r.sampledAt) >= end - 5 * 60_000);
  }, [live.readings, live.serverAt]);
  const cls = useMemo(() => classify(latest, recent, conn), [latest, recent, conn]);

  if (!snap) {
    if (live.error) return <Unavailable title={t("unavailableTitle")} body={t("appOffline")} />;
    return (
      <div className="space-y-4" aria-busy="true">
        <span className="sr-only">{t("loading")}</span>
        <div className="skeleton h-28" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton h-32" />)}</div>
        <div className="skeleton h-64" />
      </div>
    );
  }

  if (!device) {
    if (isAdmin && !registering) {
      return (
        <>
          <DeviceSetup onRegistered={onRegistered} />
          {snap.virtualOnly && <p className="text-sm"><Badge tone="info">{t("virtual")}</Badge> <span className="muted">{t("virtualOnly", { serial: snap.virtualOnly.serial })}</span></p>}
        </>
      );
    }
    if (registering) return null;
    return (
      <section className="card p-5" aria-labelledby="np-h">
        <h2 id="np-h" className="flex items-center gap-2 text-lg font-semibold"><Cpu size={20} aria-hidden />{t("noPhysicalTitle")}</h2>
        <p className="muted mt-2 text-sm leading-relaxed">{t("noPhysicalBody")}</p>
        {snap.virtualOnly && <p className="mt-2 text-sm"><Badge tone="info">{t("virtual")}</Badge> <span className="muted">{t("virtualOnly", { serial: snap.virtualOnly.serial })}</span></p>}
        <p className="mt-3 text-sm font-semibold">{t("askAdmin")}</p>
      </section>
    );
  }

  // a genuine household leak (not the virtual practice device, not the firmware's software simulation)
  const genuineLeak = !!household?.activeLeak && !household.activeLeak.isSimulation && !household.activeLeak.software;
  // labelled as experimental unless the calibrated rule (or an older firmware's alarm) is also active
  const experimentalOnly = cls.gas === "experimental_alarm" || (cls.gas !== "alarm" && genuineLeak && !!household?.activeLeak?.experimental);
  const ageS = latest && serverNow !== null ? Math.max(0, Math.round((serverNow - Date.parse(latest.receivedAt)) / 1000)) : null;

  return (
    <div className="space-y-4">
      {/* Emergency first: a firmware gas alarm or an active household leak outranks everything below. */}
      {(cls.gas === "alarm" || cls.gas === "experimental_alarm" || genuineLeak) && (
        <section role="alert" className="card border-danger/40 bg-danger-soft p-4">
          <h2 className="flex items-center gap-2 font-semibold text-danger"><AlertTriangle size={20} aria-hidden />{experimentalOnly ? t("expTitle") : t("alarmTitle")}</h2>
          <p className="mt-1 text-sm font-semibold text-ink">{experimentalOnly ? t("expBody") : t("alarmBody")}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Link href="/app/help#leak-h" className="btn btn-danger btn-sm"><BookOpenCheck size={16} aria-hidden />{t("emergencySteps")}</Link>
            <Link href="/app/alerts" className="btn btn-secondary btn-sm"><Bell size={16} aria-hidden />{t("viewAlerts")}</Link>
          </div>
        </section>
      )}
      {cls.gas === "simulated_alarm" && (
        <p role="status" className="card-flat flex items-start gap-2 border-warn/40 bg-warn-soft p-3 text-sm font-semibold text-warn">
          <FlaskConical size={18} className="mt-0.5 shrink-0" aria-hidden />{t("simAlarm")}
        </p>
      )}
      {conn !== "connected" && (
        <Unavailable title={t("unavailableTitle")}
          body={appDown ? t("appOffline") : conn === "never" ? t(isAdmin ? "neverBodyAdmin" : "neverBody") : t("unavailableBody", { seconds: ageS ?? 0 })} />
      )}
      {conn === "never" && !appDown && isAdmin && !registering && (
        <section className="card p-4" aria-labelledby="bridge-h">
          <h2 id="bridge-h" className="mb-2 font-semibold">{t("connectSteps")}</h2>
          <BridgeSteps />
        </section>
      )}

      <Overview device={device} latest={latest} dState={dState} ageS={ageS} />

      <section aria-labelledby="sensors-h">
        <h2 id="sensors-h" className="sr-only">{t("sensors")}</h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <GasCard label={t("mq6")} value={latest?.mq6 ?? null} valid={!!latest?.mq6Valid} baseline={latest?.mq6Baseline ?? null}
            threshold={latest?.mq6Threshold ?? null} ready={baselineReady(latest)} conn={conn} icon={<Flame size={18} aria-hidden />} />
          <GasCard label={t("mq2")} value={latest?.mq2 ?? null} valid={!!latest?.mq2Valid} baseline={latest?.mq2Baseline ?? null}
            threshold={latest?.mq2Threshold ?? null} ready={baselineReady(latest)} conn={conn} icon={<Wind size={18} aria-hidden />} />
          <EnvCard label={t("temperature")} value={latest?.dhtValid ? latest.t : null} unit="°C" failed={!!latest && !latest.dhtValid} conn={conn}
            icon={<Thermometer size={18} aria-hidden />} />
          <EnvCard label={t("humidity")} value={latest?.dhtValid ? latest.h : null} unit="%" failed={!!latest && !latest.dhtValid} conn={conn}
            icon={<Droplets size={18} aria-hidden />} />
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Indicators latest={latest} conn={conn} />
        <Detection cls={cls} latest={latest} />
      </div>

      <section className="card p-4" aria-labelledby="charts-h">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 id="charts-h" className="flex items-center gap-2 font-semibold"><Activity size={18} aria-hidden />{t("charts")}</h2>
          <div role="group" aria-label={t("windowLabel")} className="inline-flex rounded-full border border-line bg-surface p-0.5">
            {WINDOWS.map((m) => (
              <button key={m} type="button" onClick={() => setWin(m)} aria-pressed={win === m}
                className={`min-h-9 rounded-full px-3 text-sm font-semibold transition-colors ${win === m ? "bg-accent text-white" : "text-ink-2 hover:text-ink"}`}>
                {t(`window${m}`)}
              </button>
            ))}
          </div>
        </div>
        <Charts readings={live.readings} end={live.serverAt} windowMs={win * 60_000} intervalMs={interval}
          mq6Threshold={baselineReady(latest) ? latest?.mq6Threshold ?? null : null} mq2Threshold={baselineReady(latest) ? latest?.mq2Threshold ?? null : null}
          exp={latest?.expEnabled && latest.expConfig ? latest.expConfig : null} />
        <p className="muted mt-2 text-xs">{t("chartNote")}</p>
      </section>

      <Diagnostics latest={latest} device={device} lastValidGas={snap.lastValidGas} lastValidEnv={snap.lastValidEnv} />
    </div>
  );
}

function Unavailable({ title, body }: { title: string; body: string }) {
  return (
    <section role="status" className="card-flat flex items-start gap-3 border-warn/40 bg-warn-soft p-4">
      <WifiOff size={20} className="mt-0.5 shrink-0 text-warn" aria-hidden />
      <div><h2 className="font-semibold text-warn">{title}</h2><p className="mt-0.5 text-sm text-ink">{body}</p></div>
    </section>
  );
}

const STATE_TONE: Record<string, BadgeTone> = { connected: "ok", initializing: "gold", disconnected: "warn", never: "muted" };

function useStatusText() {
  const t = useTranslations("live");
  return (s: string | null | undefined) => (!s ? t("notReported") : KNOWN_STATUS.includes(s) ? t(`fw.${s}`) : s);
}

function Overview({ device, latest, dState, ageS }: { device: LiveDevice; latest: LiveReading | null; dState: string; ageS: number | null }) {
  const t = useTranslations("live");
  const f = useFormatter();
  const statusText = useStatusText();
  return (
    <section className="card p-4" aria-labelledby="dev-h">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="icon-tile" aria-hidden><Cpu size={20} /></span>
          <div className="min-w-0">
            <h2 id="dev-h" className="truncate text-lg font-semibold">{device.name}</h2>
            <p className="muted text-xs">{device.serial} · {t("physical")}</p>
          </div>
        </div>
        <Badge tone={STATE_TONE[dState] ?? "muted"} dot>{t(`state.${dState}`)}</Badge>
      </div>
      <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
        <div><dt className="muted text-xs">{t("lastTelemetry")}</dt>
          <dd className="font-semibold tabular-nums">{latest ? <>{f.dateTime(new Date(latest.receivedAt), { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Asia/Kolkata" })}
            {ageS !== null && <span className="muted font-normal"> · {t("secondsAgo", { seconds: ageS })}</span>}</> : t("notReported")}</dd></div>
        <div><dt className="muted text-xs">{t("systemStatus")}</dt><dd className="font-semibold">{statusText(latest?.status)}</dd></div>
        <div><dt className="muted text-xs">{t("firmware")}</dt><dd className="font-semibold">{latest?.firmware ?? device.firmware ?? t("notReported")}</dd></div>
      </dl>
    </section>
  );
}

function Stale({ conn }: { conn: Connection }) {
  const t = useTranslations("live");
  return conn === "connected" ? null : <span className="muted text-xs">{t("lastReported")}</span>;
}

function GasCard({ label, value, valid, baseline, threshold, ready, conn, icon }: {
  label: string; value: number | null; valid: boolean; baseline: number | null; threshold: number | null; ready: boolean; conn: Connection; icon: ReactNode;
}) {
  const t = useTranslations("live");
  const f = useFormatter();
  const over = ready && value !== null && threshold !== null && value >= threshold;
  const pct = value === null ? 0 : Math.min(100, (value / 4095) * 100);
  const thPct = ready && threshold ? Math.min(100, (threshold / 4095) * 100) : null;
  return (
    <div className={`card p-3.5 ${over && conn === "connected" ? "border-danger/50" : ""}`}>
      <p className="flex items-center gap-1.5 text-sm font-semibold text-ink-2">{icon}{label}</p>
      <p className={`mt-1 text-3xl font-bold tabular-nums ${conn !== "connected" ? "text-ink-2" : over ? "text-danger" : ""}`}>
        {value === null ? "--" : f.number(value)} <span className="text-sm font-semibold text-ink-2">{t("adc")}</span>
      </p>
      <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-surface" aria-hidden>
        <div className="relative h-full">
          <div className={`h-full rounded-full ${over ? "bg-danger" : "bg-accent"}`} style={{ width: `${pct}%` }} />
          {thPct !== null && <div className="absolute top-0 h-full w-0.5 bg-ink" style={{ left: `${thPct}%` }} />}
        </div>
      </div>
      <p className="muted mt-1.5 text-xs tabular-nums">
        {ready ? `${t("baseline")} ${baseline ?? "--"} · ${t("threshold")} ${threshold ?? "--"}` : t("init.waitingShort")}
      </p>
      {!valid && value !== null && <p className="mt-1 text-xs font-semibold text-warn">{t("sensorFault")}</p>}
      <Stale conn={conn} />
    </div>
  );
}

function EnvCard({ label, value, unit, failed, conn, icon }: { label: string; value: number | null; unit: string; failed: boolean; conn: Connection; icon: ReactNode }) {
  const t = useTranslations("live");
  const f = useFormatter();
  return (
    <div className="card p-3.5">
      <p className="flex items-center gap-1.5 text-sm font-semibold text-ink-2">{icon}{label}</p>
      <p className={`mt-1 text-3xl font-bold tabular-nums ${conn !== "connected" ? "text-ink-2" : ""}`}>
        {value === null ? "--" : f.number(value, { maximumFractionDigits: 1, minimumFractionDigits: 1 })} <span className="text-sm font-semibold text-ink-2">{unit}</span>
      </p>
      {failed && <p className="mt-1 text-xs font-semibold text-warn">{t("dhtFailed")}</p>}
      <Stale conn={conn} />
    </div>
  );
}

function Led({ color, state, label, meaning }: { color: "green" | "blue" | "red"; state: LedView; label: string; meaning: string }) {
  const t = useTranslations("live");
  const tone: BadgeTone = state === "unknown" ? "muted" : state === "off" ? "muted" : color === "red" ? "danger" : color === "blue" ? "info" : "ok";
  return (
    <li className="flex items-center gap-3 py-2">
      <span className={`led led-${color}`} data-state={state} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-semibold leading-tight">{label}</p>
        <p className="muted text-xs leading-snug">{meaning}</p>
      </div>
      <Badge tone={tone}>{t(`view.${state}`)}</Badge>
    </li>
  );
}

function Indicators({ latest, conn }: { latest: LiveReading | null; conn: Connection }) {
  const t = useTranslations("live");
  const ir = conn === "connected" && latest ? latest.ir : null;
  const buzzer = conn === "connected" && latest ? latest.buzzer : null;
  return (
    <section className="card p-4" aria-labelledby="ind-h">
      <h2 id="ind-h" className="font-semibold">{t("indicators")}</h2>
      <ul className="mt-1 divide-y divide-line">
        <Led color="green" state={ledView(latest?.green, conn)} label={t("led.green")} meaning={t("ledMeaning.green")} />
        <Led color="blue" state={ledView(latest?.blue, conn, latest?.blueMode)} label={t("led.blue")} meaning={t("ledMeaning.blue")} />
        <Led color="red" state={ledView(latest?.red, conn)} label={t("led.red")} meaning={t("ledMeaning.red")} />
        <li className="flex items-center gap-3 py-2">
          <span className="icon-tile h-9 w-9" aria-hidden>{ir ? <Eye size={18} /> : <EyeOff size={18} />}</span>
          <p className="flex-1 font-semibold">{t("ir")}</p>
          <Badge tone={ir === null ? "muted" : ir ? "info" : "muted"}>{ir === null ? t("view.unknown") : ir ? t("irDetected") : t("irClear")}</Badge>
        </li>
        <li className="flex items-center gap-3 py-2">
          <span className="icon-tile h-9 w-9" aria-hidden>{buzzer ? <Volume2 size={18} /> : <VolumeX size={18} />}</span>
          <div className="min-w-0 flex-1"><p className="font-semibold leading-tight">{t("buzzer")}</p><p className="muted text-xs">{t("buzzerMeaning")}</p></div>
          <Badge tone={buzzer === null ? "muted" : buzzer ? "danger" : "muted"}>{buzzer === null ? t("view.unknown") : buzzer ? t("view.on") : t("view.off")}</Badge>
        </li>
      </ul>
    </section>
  );
}

const GAS_TONE: Record<string, BadgeTone> = { alarm: "danger", experimental_alarm: "danger", simulated_alarm: "warn", elevated: "warn", normal: "ok", not_ready: "muted", unavailable: "muted" };
const COOK_TONE: Record<string, BadgeTone> = { possible: "info", presence_only: "muted", none: "muted", suppressed_by_gas: "warn", unavailable: "muted" };

function Detection({ cls, latest }: { cls: ReturnType<typeof classify>; latest: LiveReading | null }) {
  const t = useTranslations("live");
  return (
    <section className="card p-4" aria-labelledby="det-h">
      <h2 id="det-h" className="font-semibold">{t("detection")}</h2>
      <ul className="mt-1 divide-y divide-line text-sm">
        <li className="py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold">{t("gasHazard")}</p>
            <Badge tone={GAS_TONE[cls.gas]} dot>{t(`gas.${cls.gas}`, { count: latest?.highCount ?? 0, required: latest?.highRequired ?? 3 })}</Badge>
          </div>
        </li>
        <li className="py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold">{t("fire")}</p>
            <Badge tone="muted">{t("fireUnavailable")}</Badge>
          </div>
          <p className="muted mt-1 text-xs leading-relaxed">{t("fireNote")}</p>
        </li>
        <li className="py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-2 font-semibold">{t("cooking")} <Badge tone="gold">{t("experimental")}</Badge></p>
            <Badge tone={COOK_TONE[cls.cooking]}>{t(`cook.${cls.cooking}`)}</Badge>
          </div>
          <p className="muted mt-1 text-xs leading-relaxed">{t("cookNote")}</p>
        </li>
      </ul>
    </section>
  );
}

function Diagnostics({ latest, device, lastValidGas, lastValidEnv }: {
  latest: LiveReading | null; device: { bootId: string | null; uptimeS: number | null };
  lastValidGas: { at: string; mq6: number | null; mq2: number | null } | null; lastValidEnv: { at: string; t: number | null; h: number | null } | null;
}) {
  const t = useTranslations("live");
  const f = useFormatter();
  const statusText = useStatusText();
  const when = (iso: string) => f.dateTime(new Date(iso), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Asia/Kolkata" });
  const exp = latest?.expConfig ?? null;
  const init = !latest ? null : latest.status === "CALIBRATING" ? "calibrating" : latest.status === "CALIBRATION_FAILED" ? "failed" : baselineReady(latest) ? "ready" : "waiting";
  const rows: [string, ReactNode][] = [
    [t("initialization"), init ? <Badge tone={init === "ready" ? "ok" : init === "failed" ? "danger" : "gold"}>{t(`init.${init}`)}</Badge> : t("notReported")],
    [`MQ-6 ${t("baseline")} / ${t("threshold")}`, latest ? `${latest.mq6Baseline ?? "--"} / ${latest.mq6Threshold ?? "--"}` : t("notReported")],
    [`MQ-2 ${t("baseline")} / ${t("threshold")}`, latest ? `${latest.mq2Baseline ?? "--"} / ${latest.mq2Threshold ?? "--"}` : t("notReported")],
    [t("highReadings"), latest?.highCount !== null && latest?.highCount !== undefined ? `${latest.highCount} / ${latest.highRequired ?? "--"}` : t("notReported")],
    [t("expMode"), latest?.expEnabled === null || latest?.expEnabled === undefined ? t("notReported")
      : <Badge tone={!latest.expEnabled ? "muted" : latest.expAlarm ? "danger" : latest.expReady ? "ok" : "gold"}>
          {t(!latest.expEnabled ? "exp.off" : latest.expAlarm ? "exp.alarm" : latest.expReady ? "exp.watching" : "exp.warming")}</Badge>],
    [t("expThresholds"), exp ? `MQ-6 ≥ ${exp.mq6} · MQ-2 ≥ ${exp.mq2}` : t("notReported")],
    [t("expRecovery"), exp ? `MQ-6 < ${exp.mq6_clear} · MQ-2 < ${exp.mq2_clear}` : t("notReported")],
    [t("expHighReadings"), latest?.expCount !== null && latest?.expCount !== undefined ? `${latest.expCount} / ${latest.expRequired ?? "--"}` : t("notReported")],
    [t("expTemp"), exp ? `≥ ${exp.temp_c} °C: ${latest?.expTempSupport ? t("exp.tempYes") : t("exp.tempNo")}` : t("notReported")],
    [t("systemStatus"), statusText(latest?.status)],
    [t("lastValidGas"), lastValidGas ? `MQ-6 ${lastValidGas.mq6 ?? "--"} · MQ-2 ${lastValidGas.mq2 ?? "--"} · ${when(lastValidGas.at)}` : t("notReported")],
    [t("lastValidEnv"), lastValidEnv ? `${lastValidEnv.t ?? "--"} °C · ${lastValidEnv.h ?? "--"} % · ${when(lastValidEnv.at)}` : t("notReported")],
    [t("uptime"), device.uptimeS !== null ? `${Math.floor(device.uptimeS / 60)} min ${device.uptimeS % 60} s` : t("notReported")],
    [t("bootId"), device.bootId ?? t("notReported")],
  ];
  return (
    <section className="card p-4" aria-labelledby="diag-h">
      <h2 id="diag-h" className="font-semibold">{t("diagnostics")}</h2>
      <dl className="mt-2 grid grid-cols-1 gap-x-6 text-sm sm:grid-cols-2">
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-baseline justify-between gap-3 border-b border-line py-2 last:border-b-0 sm:[&:nth-last-child(2)]:border-b-0">
            <dt className="muted">{k}</dt><dd className="text-right font-semibold tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      {latest?.simulated && <p className="mt-2 text-xs font-semibold text-warn">{t("simulatedData")}</p>}
      {exp && <p className="muted mt-2 text-xs leading-relaxed">{t("expNote", { warmup: exp.warmup_s })}</p>}
    </section>
  );
}

/** Both charts recompute only when readings, the window or the window end (a poll) change: not every second. */
const Charts = memo(function Charts({ readings, end, windowMs, intervalMs, mq6Threshold, mq2Threshold, exp }: {
  readings: LiveReading[]; end: number | null; windowMs: number; intervalMs: number; mq6Threshold: number | null; mq2Threshold: number | null;
  exp: { mq6: number; mq2: number } | null;
}) {
  const t = useTranslations("live");
  const pts = useMemo(() => (end === null ? [] : chartPoints(readings, end, windowMs, intervalMs)), [readings, end, windowMs, intervalMs]);
  const domain: [number, number] = end === null ? [0, 1] : [end - windowMs, end];
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <LiveChart title={t("gasChart")} data={pts} domain={domain} empty={t("chartEmpty")}
        lines={[{ key: "mq6", label: "MQ-6", color: CHART_COLORS.a }, { key: "mq2", label: "MQ-2", color: CHART_COLORS.b }]}
        refs={[mq6Threshold !== null ? { y: mq6Threshold, color: CHART_COLORS.a, label: `MQ-6 ${t("threshold")}` } : null,
          mq2Threshold !== null ? { y: mq2Threshold, color: CHART_COLORS.b, label: `MQ-2 ${t("threshold")}` } : null,
          exp ? { y: exp.mq6, color: CHART_COLORS.a, label: `MQ-6 ${t("expShort")}`, dash: "1 5" } : null,
          exp ? { y: exp.mq2, color: CHART_COLORS.b, label: `MQ-2 ${t("expShort")}`, dash: "1 5" } : null]} unit={t("adc")} />
      <LiveChart title={t("envChart")} data={pts} domain={domain} empty={t("chartEmpty")}
        lines={[{ key: "t", label: `${t("temperature")} (°C)`, color: CHART_COLORS.d }, { key: "h", label: `${t("humidity")} (%)`, color: CHART_COLORS.c, right: true }]}
        refs={[]} unit="°C" rightUnit="%" />
    </div>
  );
});

function LiveChart({ title, data, domain, lines, refs, unit, rightUnit, empty }: {
  title: string; data: ChartPoint[]; domain: [number, number]; empty: string; unit: string; rightUnit?: string;
  lines: { key: keyof ChartPoint; label: string; color: string; right?: boolean }[];
  refs: ({ y: number; color: string; label: string; dash?: string } | null)[];
}) {
  const f = useFormatter();
  const has = data.some((p) => lines.some((l) => p[l.key] !== null));
  const fx = (v: number) => f.dateTime(new Date(v), { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Asia/Kolkata" });
  const axis = "#5A5E55";
  return (
    <figure className="min-w-0">
      <figcaption className="mb-1 text-sm font-semibold text-ink-2">{title}</figcaption>
      <div className="relative h-52">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 8, right: rightUnit ? 0 : 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="#DDD5C5" vertical={false} />
            <XAxis dataKey="x" type="number" scale="time" domain={domain} allowDataOverflow tickFormatter={fx} tick={{ fontSize: 10, fill: axis }} minTickGap={40} tickMargin={4} />
            <YAxis yAxisId="l" tick={{ fontSize: 10, fill: axis }} width={44} domain={["auto", "auto"]}
              label={{ value: unit, angle: -90, position: "insideLeft", offset: 10, fontSize: 10, fill: axis }} />
            {rightUnit && <YAxis yAxisId="r" orientation="right" tick={{ fontSize: 10, fill: axis }} width={40} domain={["auto", "auto"]}
              label={{ value: rightUnit, angle: 90, position: "insideRight", offset: 10, fontSize: 10, fill: axis }} />}
            <Tooltip labelFormatter={(l) => fx(Number(l))} formatter={(v, n) => [v === null || v === undefined ? "--" : f.number(Number(v), { maximumFractionDigits: 1 }), n]}
              contentStyle={{ background: "#FFFDF7", border: "1px solid #DDD5C5", borderRadius: 12, fontSize: 12 }} />
            <Legend wrapperStyle={{ fontSize: 11 }} iconSize={10} />
            {refs.map((r) => r && <ReferenceLine key={r.label} yAxisId="l" y={r.y} stroke={r.color} strokeDasharray={r.dash ?? "4 4"} ifOverflow="extendDomain" />)}
            {lines.map((l) => (
              <Line key={l.key} yAxisId={l.right ? "r" : "l"} type="linear" dataKey={l.key} name={l.label} stroke={l.color} strokeWidth={2}
                dot={false} connectNulls={false} isAnimationActive={false} />
            ))}
          </LineChart>
        </ResponsiveContainer>
        {!has && <p className="muted absolute inset-0 grid place-items-center text-sm">{empty}</p>}
      </div>
    </figure>
  );
}
