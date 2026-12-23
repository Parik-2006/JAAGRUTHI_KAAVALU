"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Pause, Play, RotateCcw, Square, Upload } from "lucide-react";
import { api } from "@/lib/client/api";
import { useErrorText } from "@/components/useErrorText";
import { ChartCard, CHART_COLORS } from "@/components/charts/ChartCard";
import { Badge } from "@/components/ui/Badge";

type Snap = { id: string; mode: string; scenario: string; seed: number; speed: number; status: string; step: number; total: number; valve: string; valveClosedBy: string | null;
  countdown: number | null; buffered: number; online: boolean; linkUp: boolean; baselines: { mq6: number; mq2: number }; thresholds: { mq6: number; mq2: number };
  custom: Record<string, number | boolean> | null;
  readings: { step: number; sampled_at: string; mq6_adc: number | null; mq2_adc: number | null; temperature_celsius: string | null; humidity_percent: string | null; warning: boolean }[];
  events: { step: number; kind: string; message: string }[] };

import { parseReplayCsv, type ReplayRow } from "@/lib/domain/replay";

export function SimLab({ scenarios, initialSession }: { scenarios: { id: number; key: string; steps: number }[]; initialSession: string | null }) {
  const t = useTranslations();
  const err = useErrorText();
  const [scenario, setScenario] = useState("gradual_mq6");
  const [seed, setSeed] = useState(42);
  const [speed, setSpeed] = useState(4);
  const [mode, setMode] = useState<"synthetic" | "replay">("synthetic");
  const [replay, setReplay] = useState<ReplayRow[] | null>(null);
  const [replayName, setReplayName] = useState("");
  const [id, setId] = useState<string | null>(initialSession);
  const [snap, setSnap] = useState<Snap | null>(null);
  const acc = useRef(0);

  const refresh = useCallback(async () => { if (id) setSnap(await api<Snap>(`/api/simulation/${id}`)); }, [id]);
  useEffect(() => { refresh(); }, [refresh]);

  useEffect(() => {
    if (!id || snap?.status !== "running") return;
    const h = setInterval(async () => {
      acc.current += (1000 / 2500) * (snap?.speed ?? 1);
      const steps = Math.min(20, Math.floor(acc.current));
      if (steps < 1) return;
      acc.current -= steps;
      try { await api(`/api/simulation/${id}/tick`, { body: { steps } }); await refresh(); } catch { /* transient */ }
    }, 1000);
    return () => clearInterval(h);
  }, [id, snap?.status, snap?.speed, refresh]);

  const start = async () => {
    try {
      const r = await api<{ id: string }>("/api/simulation", { body: mode === "replay"
        ? { scenario: "replay", mode, speed, replay: replay ?? [], replaySource: replayName }
        : { scenario, mode, seed, speed } });
      setId(r.id);
    } catch (e) { toast.error(err(e)); }
  };
  const control = async (action: string, sp?: number) => { if (!id) return; try { await api(`/api/simulation/${id}/control`, { body: { action, speed: sp } }); await refresh(); } catch (e) { toast.error(err(e)); } };

  const chart = (snap?.readings ?? []).map((r) => ({ at: r.sampled_at, mq6: r.mq6_adc, mq2: r.mq2_adc }));
  return (
    <div className="space-y-4">
      <section className="card grid gap-3 p-4 md:grid-cols-4" data-tour="sys_simulation-0">
        <label className="text-sm md:col-span-1"><span className="label">{t("sys.mode")}</span>
          <select className="input" value={mode} onChange={(e) => setMode(e.target.value as "synthetic")}>
            <option value="synthetic">{t("sys.synthetic")}</option><option value="replay">{t("sys.replay")}</option></select></label>
        {mode === "synthetic" ? (
          <label className="text-sm md:col-span-2"><span className="label">{t("sys.scenario")}</span>
            <select className="input" value={scenario} onChange={(e) => setScenario(e.target.value)}>
              {scenarios.map((s) => <option key={s.key} value={s.key}>{s.id}. {t(`sim.scenario.${s.key as "normal_ambient"}`)}</option>)}</select></label>
        ) : (
          <label className="text-sm md:col-span-2"><span className="label">{t("sys.replayUpload")}</span>
            <span className="flex items-center gap-2"><Upload size={16} aria-hidden />
              <input type="file" accept=".csv,.txt" className="text-sm" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; setReplayName(f.name); setReplay(parseReplayCsv(await f.text())); }} /></span>
            {replay && <span className="muted">{t("sys.replayRows", { n: replay.length })}</span>}</label>
        )}
        <label className="text-sm"><span className="label">{t("sys.seed")}</span><input type="number" className="input" value={seed} min={0} onChange={(e) => setSeed(Number(e.target.value))} disabled={mode === "replay"} /></label>
        <div className="flex flex-wrap gap-2 md:col-span-4" data-tour="sys_simulation-1">
          <button className="btn btn-primary" onClick={start} disabled={mode === "replay" && !replay?.length}><Play size={16} aria-hidden />{t("sys.start")}</button>
          {snap?.status === "running" && <button className="btn btn-secondary" onClick={() => control("pause")}><Pause size={16} aria-hidden />{t("sys.pause")}</button>}
          {snap?.status === "paused" && <button className="btn btn-secondary" onClick={() => control("resume")}><Play size={16} aria-hidden />{t("sys.resume")}</button>}
          {snap && ["running", "paused"].includes(snap.status) && <button className="btn btn-secondary" onClick={() => control("stop")}><Square size={16} aria-hidden />{t("sys.stop")}</button>}
          {snap && <button className="btn btn-secondary" onClick={() => control("reset")}><RotateCcw size={16} aria-hidden />{t("sys.reset")}</button>}
          <label className="ml-auto flex items-center gap-2 text-sm">{t("sys.speed")}
            <select className="input min-h-11 w-auto" value={snap?.speed ?? speed} onChange={(e) => { const v = Number(e.target.value); setSpeed(v); control("speed", v); }}>
              {[0.5, 1, 2, 4, 8, 16].map((v) => <option key={v} value={v}>{v}x</option>)}</select></label>
        </div>
      </section>

      {snap && (
        <>
          <section className="card flex flex-wrap items-center gap-2 p-4 text-sm" aria-live="polite">
            <Badge tone="info">{t("common.simulation")}</Badge><Badge>{snap.status}</Badge>
            <span>{t(`sim.scenario.${snap.scenario as "normal_ambient"}`)} · seed {snap.seed} · {snap.step}/{snap.total}</span>
            <span className="ml-auto flex flex-wrap gap-2">
              <Badge tone={snap.valve === "closed" ? "warn" : "ok"}>{t("sys.valve")}: {snap.valve}{snap.valveClosedBy ? ` (${t(`sim.valveClosedBy.${snap.valveClosedBy as "command"}`)})` : ""}</Badge>
              {snap.countdown !== null && <Badge tone="danger">{t("sys.countdown")} {(snap.countdown * 2.5).toFixed(0)} s</Badge>}
              <Badge tone={snap.online ? "ok" : "warn"}>ESP32 {snap.online ? "on" : "off"}</Badge>
              <Badge tone={snap.linkUp ? "ok" : "warn"}>{t("sys.link")} {snap.linkUp ? "up" : "down"}</Badge>
              {snap.buffered > 0 && <Badge tone="warn">{t("sys.buffered")}: {snap.buffered}</Badge>}
            </span>
          </section>
          <div className="grid gap-4 lg:grid-cols-2">
            <ChartCard title="MQ-6 (virtual)" explain={t("sys.adcNote")} unit="ADC" data={chart} series={[{ key: "mq6", label: "MQ-6", color: CHART_COLORS.a }]}
              refs={[{ y: snap.baselines.mq6, label: t("sys.baseline"), color: CHART_COLORS.e }, { y: snap.thresholds.mq6, label: t("sys.threshold"), color: CHART_COLORS.d }]} />
            <ChartCard title="MQ-2 (virtual)" explain={t("sys.adcNote")} unit="ADC" data={chart} series={[{ key: "mq2", label: "MQ-2", color: CHART_COLORS.b }]}
              refs={[{ y: snap.baselines.mq2, label: t("sys.baseline"), color: CHART_COLORS.e }, { y: snap.thresholds.mq2, label: t("sys.threshold"), color: CHART_COLORS.d }]} />
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <form className="card space-y-2 p-4 text-sm" onSubmit={async (e) => {
              e.preventDefault(); const fd = new FormData(e.currentTarget); const n = (k: string) => (fd.get(k) === "" ? undefined : Number(fd.get(k)));
              try { await api(`/api/simulation/${snap.id}/custom`, { body: { custom: { mq6: n("mq6"), mq2: n("mq2"), temperature: n("t"), humidity: n("h"), ir: fd.get("ir") === "on" || undefined } } }); toast.success(t("common.saved")); }
              catch (x) { toast.error(err(x)); }
            }}>
              <h2 className="font-bold">{t("sys.custom")}</h2>
              <div className="grid grid-cols-2 gap-2">
                <label>MQ-6<input name="mq6" type="number" min={0} max={4095} className="input min-h-11" /></label>
                <label>MQ-2<input name="mq2" type="number" min={0} max={4095} className="input min-h-11" /></label>
                <label>°C<input name="t" type="number" step="0.1" min={-40} max={85} className="input min-h-11" /></label>
                <label>%RH<input name="h" type="number" step="0.1" min={0} max={100} className="input min-h-11" /></label>
              </div>
              <label className="flex items-center gap-2"><input type="checkbox" name="ir" className="h-5 w-5" />IR</label>
              <div className="flex gap-2"><button className="btn btn-primary min-h-11 flex-1">{t("sys.applyCustom")}</button>
                <button type="button" className="btn btn-secondary min-h-11" onClick={() => api(`/api/simulation/${snap.id}/custom`, { body: { custom: null } })}>{t("sys.clearCustom")}</button></div>
            </form>
            <section className="card p-4 lg:col-span-2" data-tour="sys_simulation-2">
              <h2 className="mb-2 font-bold">{t("sys.timeline")}</h2>
              <ol className="max-h-80 space-y-1.5 overflow-y-auto text-sm">
                {[...snap.events].reverse().map((e, i) => (
                  <li key={i} className="flex gap-2"><span className="muted w-12 shrink-0 tabular-nums">#{e.step}</span>
                    <span><b>{t.has(`sim.event.${e.kind}`) ? t(`sim.event.${e.kind}`) : e.kind}</b> <span className="muted">{e.message}</span></span></li>
                ))}
              </ol>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
