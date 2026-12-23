"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Download, Play, Square, Tag } from "lucide-react";
import { api } from "@/lib/client/api";
import { useErrorText } from "@/components/useErrorText";
import { Field } from "@/components/ui/Field";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import type { sysSessions } from "@/lib/server/system";

type S = Awaited<ReturnType<typeof sysSessions>>[number];

export function LabClient({ devices, sessions }: { devices: { id: string; serial: string }[]; sessions: S[] }) {
  const t = useTranslations("sys");
  const f = useFormatter();
  const err = useErrorText();
  const router = useRouter();
  const [cmp, setCmp] = useState<string[]>([]);
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); router.refresh(); } catch (e) { toast.error(err(e)); } };
  const chosen = sessions.filter((s) => cmp.includes(s.id));
  return (
    <>
      <form data-tour="sys_lab-0" className="card grid gap-3 p-4 sm:grid-cols-2" onSubmit={(e) => {
        e.preventDefault(); const fd = new FormData(e.currentTarget);
        act(() => api("/api/system/sessions", { body: { deviceId: fd.get("device"), name: fd.get("name"), intervalMs: Number(fd.get("interval")), softwareSim: fd.get("sim") === "on", keep: fd.get("keep") === "on", notes: String(fd.get("notes") || "") || undefined } }));
      }}>
        <label className="text-sm"><span className="label">{t("selectDevice")}</span>
          <select name="device" className="input" required>{devices.map((d) => <option key={d.id} value={d.id}>{d.serial}</option>)}</select></label>
        <Field id="s-name" name="name" label={t("sessionName")} required minLength={2} defaultValue={`Ambient ${new Date().toISOString().slice(0, 10)}`} />
        <Field id="s-int" name="interval" type="number" label={`${t("interval")} (ms)`} defaultValue={2500} min={500} />
        <Field id="s-notes" name="notes" label={t("annotations")} />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="sim" className="h-5 w-5" />{t("softwareSim")}</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="keep" defaultChecked className="h-5 w-5" />{t("keepHighRes")}</label>
        <button className="btn btn-primary sm:col-span-2" disabled={!devices.length}><Play size={16} aria-hidden />{t("sessionStart")}</button>
      </form>
      <p className="muted text-sm">Firmware tags readings with a session when the session id is set on the device (serial command <code>S &lt;uuid&gt;</code>).</p>
      {sessions.length === 0 ? <EmptyState title={t("noDevices")} /> : (
        <ul className="space-y-2" data-tour="sys_lab-1">
          {sessions.map((s) => (
            <li key={s.id} className="card flex flex-wrap items-center gap-2 p-3 text-sm">
              <input type="checkbox" aria-label={t("compare")} checked={cmp.includes(s.id)} onChange={(e) => setCmp(e.target.checked ? [...cmp, s.id].slice(-2) : cmp.filter((x) => x !== s.id))} className="h-5 w-5" />
              <div className="min-w-0 flex-1"><p className="font-semibold">{s.name} <span className="muted font-mono font-normal">{s.serial}</span></p>
                <p className="muted">{f.dateTime(new Date(s.startedAt), { dateStyle: "short", timeStyle: "short" })} → {s.endedAt ? f.dateTime(new Date(s.endedAt), { timeStyle: "short" }) : "…"} · {t("records")} {s.records} · {t("quality")} {s.quality ?? "--"}%</p></div>
              {s.softwareSim && <Badge tone="warn">software sim</Badge>}
              {!s.endedAt && <Badge tone="ok">recording</Badge>}
              {!s.endedAt && <button className="btn btn-secondary min-h-11 px-2" onClick={() => act(() => api(`/api/system/sessions/${s.id}`, { body: { action: "stop" } }))}><Square size={14} aria-hidden />{t("sessionStop")}</button>}
              <button className="btn btn-ghost min-h-11 px-2" onClick={() => act(() => api(`/api/system/sessions/${s.id}`, { body: { action: "label", label: s.softwareSim ? "software_sim_warning" : "ambient", startsAt: s.startedAt, endsAt: s.endedAt ?? new Date().toISOString() } }))}><Tag size={14} aria-hidden />{t("addLabel")}</button>
              <a className="btn btn-secondary min-h-11 px-2" href={`/api/system/sessions/${s.id}/export`}><Download size={14} aria-hidden />{t("exportCsv")}</a>
            </li>
          ))}
        </ul>
      )}
      {chosen.length === 2 && (
        <section className="card p-4 text-sm"><h2 className="mb-2 font-bold">{t("compare")}</h2>
          <table className="w-full"><thead><tr><th className="text-left" /><th className="text-left">{chosen[0]!.name}</th><th className="text-left">{chosen[1]!.name}</th></tr></thead>
            <tbody>{(["records", "quality", "intervalMs", "softwareSim"] as const).map((k) => <tr key={k} className="border-t border-line"><td className="py-1 font-semibold">{k}</td><td>{String(chosen[0]![k])}</td><td>{String(chosen[1]![k])}</td></tr>)}</tbody></table></section>
      )}
    </>
  );
}
