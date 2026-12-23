"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Play, Square } from "lucide-react";
import { api } from "@/lib/client/api";
import { useErrorText } from "@/components/useErrorText";
import { useStatus } from "@/components/StatusProvider";

/** Guided, simplified practice on the household's virtual device. Detailed controls live in the engineering console. */
export function PracticeClient({ missions }: { missions: string[] }) {
  const t = useTranslations();
  const err = useErrorText();
  const router = useRouter();
  const { status, reload } = useStatus();
  const [session, setSession] = useState<string | null>(status?.simulation?.id ?? null);
  const [progress, setProgress] = useState<{ step: number; total: number; status: string } | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (!session) return;
    timer.current = setInterval(async () => {
      try {
        const r = await api<{ step: number; status: string }>(`/api/simulation/${session}/tick`, { body: { steps: 2 } });
        const snap = await api<{ total: number }>(`/api/simulation/${session}?since=999999`);
        setProgress({ step: r.step, total: snap.total, status: r.status });
        reload();
        if (r.status !== "running") { clearInterval(timer.current!); if (r.status === "completed") toast.success(t("practice.done")); }
      } catch { /* keep trying while page is open */ }
    }, 2500);
    return () => { if (timer.current) clearInterval(timer.current); };
  }, [session, reload, t]);

  const start = async (scenario: string) => {
    try { const r = await api<{ id: string }>("/api/simulation", { body: { scenario, mode: "practice", speed: 2 } }); setSession(r.id); router.push("/app/practice"); }
    catch (e) { toast.error(err(e)); }
  };
  const stop = async () => { if (session) await api(`/api/simulation/${session}/control`, { body: { action: "stop" } }).catch(() => {}); setSession(null); setProgress(null); reload(); };

  return (
    <div className="space-y-3">
      {session && (
        <div className="card flex items-center gap-3 p-4" role="status">
          <span className="font-semibold">{progress?.status === "completed" ? t("practice.done") : t("practice.running")}</span>
          {progress && <progress className="h-2 flex-1 accent-[var(--accent)]" value={progress.step} max={progress.total || 1} />}
          <button className="btn btn-secondary min-h-11" onClick={stop}><Square size={16} aria-hidden />{t("practice.stop")}</button>
        </div>
      )}
      <ul className="grid gap-3 sm:grid-cols-2">
        {missions.map((m, i) => (
          <li key={m} className="card flex flex-col gap-2 p-4">
            <span className="muted text-xs font-semibold">{i + 1}</span>
            <span className="font-bold">{t(`practice.missions.${m as "normal_ambient"}`)}</span>
            <button className="btn btn-primary mt-auto min-h-11" disabled={!!session && progress?.status === "running"} onClick={() => start(m)}><Play size={16} aria-hidden />{t("practice.start")}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
