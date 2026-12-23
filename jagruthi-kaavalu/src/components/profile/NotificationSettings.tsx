"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import { BellOff, BellRing, CheckCircle2, Info, Loader2, Send, XCircle } from "lucide-react";
import { api } from "@/lib/client/api";
import { disablePushHere, enablePush, type EnableResult } from "@/lib/client/push";
import { useBrowserPush } from "@/hooks/useReadiness";
import { useErrorText } from "@/components/useErrorText";

type ServerState = { configured: boolean; activeSubscriptions: number; thisBrowserRegistered: boolean | null; lastAcceptedAt: string | null };

function Toggle({ label, checked, disabled, onChange, testId }: { label: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void; testId?: string }) {
  return (
    <label className={`flex min-h-12 items-center justify-between gap-4 rounded-xl py-1 ${disabled ? "opacity-60" : "cursor-pointer"}`}>
      <span className="font-medium">{label}</span>
      <input type="checkbox" role="switch" className="peer sr-only" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} data-testid={testId} />
      <span aria-hidden className="relative h-7 w-12 shrink-0 rounded-full bg-line-strong/60 transition-colors after:absolute after:left-1 after:top-1 after:h-5 after:w-5 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:bg-accent peer-checked:after:translate-x-5 peer-focus-visible:outline peer-focus-visible:outline-3 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[color:var(--focus)]" />
    </label>
  );
}

/** Notification readiness and actions (P5-11). Every fact is shown separately: browser support, permission,
 *  server configuration, this browser's registration, how many browsers the account has, and the last time
 *  the push service ACCEPTED a notification (never "delivered" or "seen"). Permission is requested only
 *  when the person presses the button. */
export function NotificationSettings({ vapidKey, prefs }: { vapidKey: string; prefs: { notifyPush: boolean; notifyInfo: boolean; notifyConnectivity: boolean } }) {
  const t = useTranslations("p5.profile.push");
  const tp = useTranslations("profile");
  const f = useFormatter();
  const err = useErrorText();
  const router = useRouter();
  const { state: browser, refresh } = useBrowserPush();
  const [server, setServer] = useState<ServerState | null>(null);
  const [busy, setBusy] = useState<null | "enable" | "disable" | "test">(null);
  const [p, setP] = useState(prefs);

  const load = useCallback(async () => {
    const s = await api<ServerState>("/api/me/push", { method: "PUT", body: browser?.endpoint ? { endpoint: browser.endpoint } : {} }).catch(() => null);
    setServer(s);
  }, [browser?.endpoint]);
  useEffect(() => { if (browser) load(); }, [browser, load]);

  const RESULT: Record<EnableResult, string | null> = { ok: null, denied: t("deniedHelp"), dismissed: t("dismissed"), unsupported: t("browserNo"),
    no_sw: t("noSw"), unconfigured: t("testUnconfigured"), offline: t("offline"), rejected: t("testNone") };
  const enable = async () => {
    setBusy("enable");
    try {
      const r = await enablePush(vapidKey);
      if (r === "ok") toast.success(t("hereYes")); else toast.error(RESULT[r]!);
    } catch (e) { toast.error(err(e)); }
    finally { setBusy(null); await refresh(); }
  };
  const disable = async () => {
    setBusy("disable");
    try { await disablePushHere(); toast.success(t("disabled")); } finally { setBusy(null); await refresh(); }
  };
  const test = async () => {
    setBusy("test");
    try {
      const r = await api<{ configured: boolean; accepted: number }>("/api/me/push/test", { body: {} });
      if (!r.configured) toast.error(t("testUnconfigured"));
      else if (r.accepted > 0) toast.success(t("testSent", { count: r.accepted }));
      else toast.error(t("testNone"));
    } catch (e) { toast.error(err(e)); }
    finally { setBusy(null); load(); }
  };
  const setPref = async (body: Partial<typeof prefs>) => {
    const prev = p; setP({ ...p, ...body });
    try { await api("/api/me", { method: "PATCH", body }); router.refresh(); } catch (e) { setP(prev); toast.error(err(e)); }
  };

  const registeredHere = !!browser?.endpoint && server?.thisBrowserRegistered !== false;
  const Row = ({ label, ok, value }: { label: string; ok: boolean | null; value: string }) => (
    <div className="relative py-2 pl-7">
      <dt className="muted text-xs">
        <span aria-hidden className="absolute left-0 top-2.5">{ok === null ? <Info size={18} className="text-ink-2" /> : ok ? <CheckCircle2 size={18} className="text-accent" /> : <XCircle size={18} className="text-warn" />}</span>
        {label}
      </dt>
      <dd className="font-semibold">{value}</dd>
    </div>
  );

  return (
    <section className="card space-y-3 p-4 sm:p-5" data-tour="profile-1" aria-labelledby="notif-h" data-testid="notification-settings">
      <h2 id="notif-h" className="section-title flex scroll-mt-24 items-center gap-2"><BellRing size={20} className="text-accent" aria-hidden />{tp("notifications")}</h2>
      {!browser ? <div className="skeleton h-24" /> : (
        <dl className="divide-y divide-line" data-testid="push-facts" data-permission={browser.permission} data-registered={registeredHere ? "yes" : "no"}>
          <Row label={t("browser")} ok={browser.supported} value={browser.supported ? t("browserYes") : t("browserNo")} />
          <Row label={t("permission")} ok={browser.permission === "granted" ? true : browser.permission === "default" ? null : false} value={t(`perm.${browser.permission}`)} />
          <Row label={t("server")} ok={server ? server.configured : null} value={server ? (server.configured ? t("serverYes") : t("serverNo")) : "…"} />
          <Row label={t("here")} ok={registeredHere} value={registeredHere ? t("hereYes") : t("hereNo")} />
        </dl>
      )}
      {server && <p className="muted text-sm">{t("accountSubs", { count: server.activeSubscriptions })}
        {server.lastAcceptedAt && <> · {t("lastAccepted", { time: f.relativeTime(new Date(server.lastAcceptedAt)) })}</>}</p>}
      {browser?.permission === "denied" && <p className="notice notice-warn"><BellOff size={18} className="mt-0.5 shrink-0" aria-hidden />{t("deniedHelp")}</p>}

      {browser?.supported && vapidKey && server?.configured !== false && (
        <div className="grid gap-2 sm:grid-cols-2">
          {!registeredHere && browser.permission !== "denied" && (
            <button type="button" className="btn btn-primary" onClick={enable} disabled={busy !== null} data-testid="push-enable">
              {busy === "enable" ? <Loader2 size={18} className="animate-spin" aria-hidden /> : <BellRing size={18} aria-hidden />}{browser.endpoint ? t("retry") : t("enable")}</button>
          )}
          {registeredHere && (
            <>
              <button type="button" className="btn btn-secondary" onClick={test} disabled={busy !== null} data-testid="push-test">
                {busy === "test" ? <Loader2 size={18} className="animate-spin" aria-hidden /> : <Send size={18} aria-hidden />}{t("test")}</button>
              <button type="button" className="btn btn-ghost" onClick={disable} disabled={busy !== null} data-testid="push-disable">
                <BellOff size={18} aria-hidden />{t("disable")}</button>
            </>
          )}
        </div>
      )}
      <p className="muted text-xs">{t("limits")}</p>

      <fieldset className="border-t border-line pt-3">
        <legend className="mb-1 font-semibold">{t("categories")}</legend>
        <Toggle label={t("account")} checked={p.notifyPush} onChange={(v) => setPref({ notifyPush: v })} testId="pref-push" />
        <p className="muted text-xs">{t("critical")}</p>
        <Toggle label={t("connectivity")} checked={p.notifyConnectivity} disabled={!p.notifyPush} onChange={(v) => setPref({ notifyConnectivity: v })} />
        <Toggle label={t("info")} checked={p.notifyInfo} disabled={!p.notifyPush} onChange={(v) => setPref({ notifyInfo: v })} />
      </fieldset>
    </section>
  );
}
