"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Clock, Copy, Crown, Hourglass, Loader2, Mail, MoreHorizontal, RefreshCw, ShieldCheck, UserMinus, X } from "lucide-react";
import { api, ApiError } from "@/lib/client/api";
import { useErrorText } from "@/components/useErrorText";
import { Confirm, Dialog } from "@/components/ui/Dialog";
import { Badge } from "@/components/ui/Badge";
import { Field } from "@/components/ui/Field";
import { InviteForm } from "./InviteForm";
import type { FamilyData } from "@/lib/server/queries";

type Member = FamilyData["members"][number];
type Pending = null | { kind: "remove"; m: Member } | { kind: "transfer"; m: Member } | { kind: "revoke"; id: string; email: string };

const initials = (name: string) => name.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";

export function FamilyClient({ data, meId, isAdmin }: { data: FamilyData; meId: string; isAdmin: boolean }) {
  const t = useTranslations();
  const f = useFormatter();
  const err = useErrorText();
  const router = useRouter();
  const [sheet, setSheet] = useState<Member | null>(null);
  const [confirm, setConfirm] = useState<Pending>(null);
  const [reauth, setReauth] = useState<null | (() => Promise<void>)>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [newLink, setNewLink] = useState<null | { email: string; link: string; channel: string }>(null);
  const full = data.seats.used + data.seats.pending >= data.seats.total;
  const me = data.members.find((m) => m.id === meId);

  const run = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key);
    try { await fn(); if (ok) toast.success(ok); router.refresh(); }
    catch (e) { toast.error(err(e)); }
    finally { setBusy(null); }
  };

  /** Proposing a new administrator needs a recent password re-entry; ask once, then retry. */
  const propose = (m: Member) => run(`transfer-${m.id}`, async () => {
    try { await api(`/api/household/members/${m.id}/transfer`, { body: {} }); }
    catch (e) {
      if (e instanceof ApiError && e.code === "REAUTH_REQUIRED") {
        setReauth(() => async () => { await api(`/api/household/members/${m.id}/transfer`, { body: {} }); toast.success(t("family.transferSent", { name: m.name })); router.refresh(); });
        return;
      }
      throw e;
    }
    toast.success(t("family.transferSent", { name: m.name }));
  });

  return (
    <div className="space-y-5">
      {/* Pending administrator change */}
      {data.transfer && (
        <div role="status" className="notice notice-info items-center">
          <Hourglass size={18} className="shrink-0" aria-hidden />
          <span className="flex-1">{t("family.transferPending", { name: data.transfer.toName, time: f.relativeTime(new Date(data.transfer.expiresAt)) })}</span>
          {isAdmin && (
            <button className="btn btn-secondary btn-sm" disabled={busy === "cancel"} onClick={() => run("cancel", () => api(`/api/household/transfers/${data.transfer!.id}`, { method: "DELETE" }))}>
              {t("family.transferCancel")}</button>
          )}
        </div>
      )}

      {/* Administrator's seat choice */}
      {isAdmin && me && (
        <section className="card p-4" aria-labelledby="seat-h">
          <label className="flex cursor-pointer items-start justify-between gap-4">
            <span className="min-w-0"><span id="seat-h" className="block font-semibold">{t("family.adminSeatToggle")}</span>
              <span className="muted mt-0.5 block text-sm">{t("family.adminSeatHelp")}</span></span>
            <input type="checkbox" role="switch" className="peer sr-only" checked={me.occupiesSeat} disabled={busy === "seat" || (!me.occupiesSeat && full)}
              onChange={(e) => run("seat", () => api("/api/household/seat", { body: { occupies: e.target.checked } }))} />
            <span aria-hidden className="relative mt-1 h-7 w-12 shrink-0 rounded-full bg-line-strong/60 transition-colors after:absolute after:left-1 after:top-1 after:h-5 after:w-5 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:bg-accent peer-checked:after:translate-x-5 peer-disabled:opacity-50 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[color:var(--focus)]" />
          </label>
        </section>
      )}

      {/* People */}
      <section aria-labelledby="people-h" data-tour="family-2">
        <h2 id="people-h" className="section-title mb-3">{t("family.membersTitle")}</h2>
        <ul className="space-y-2.5">
          {data.members.map((m) => (
            <li key={m.id} className="card flex items-center gap-3 p-3.5">
              <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-bold ${m.role === "admin" ? "bg-gold-soft text-gold-text" : "bg-accent-soft text-accent-strong"}`} aria-hidden>
                {m.role === "admin" ? <Crown size={18} /> : initials(m.name)}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-semibold [overflow-wrap:anywhere]">{m.name} {m.id === meId && <span className="muted font-normal">{t("family.you")}</span>}</p>
                <p className="muted text-sm [overflow-wrap:anywhere]">{m.email}</p>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <Badge tone={m.role === "admin" ? "gold" : "ok"}>{m.role === "admin" ? t("family.admin") : t("family.member")}</Badge>
                  {m.role === "admin" && m.occupiesSeat && <Badge tone="muted">{t("family.usesSeat")}</Badge>}
                  <span className="muted text-xs">{t("family.joined", { date: f.dateTime(new Date(m.joinedAt), { dateStyle: "medium" }) })}</span>
                </div>
              </div>
              {isAdmin && m.id !== meId && m.role === "member" && (
                <button className="btn btn-ghost btn-icon shrink-0 text-ink-2" aria-label={t("family.actionsFor", { name: m.name })} aria-haspopup="dialog" onClick={() => setSheet(m)}>
                  <MoreHorizontal size={20} aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>

      {/* Invitations */}
      {isAdmin && (
        <section aria-labelledby="inv-h" data-tour="family-3">
          <h2 id="inv-h" className="section-title mb-3">{t("family.invitationsTitle")}</h2>
          {data.invitations.length === 0 ? <p className="muted rounded-card border border-dashed border-line p-3.5 text-sm">{t("family.noInvitations")}</p> : (
            <ul className="space-y-2.5">
              {data.invitations.map((i) => (
                <li key={i.id} className="card-flat flex flex-wrap items-center gap-3 border-dashed p-3.5">
                  <span className="icon-tile bg-gold-soft text-gold-text"><Clock size={18} aria-hidden /></span>
                  <div className="min-w-0 flex-1 basis-40">
                    <p className="font-semibold [overflow-wrap:anywhere]">{i.email}</p>
                    <p className="muted flex flex-wrap items-center gap-1.5 text-sm">
                      <Badge tone={i.status === "pending" ? "gold" : "muted"}>{t(i.status === "pending" ? "family.statusPending" : "family.statusExpired")}</Badge>
                      {i.status === "pending" ? t("family.expires", { time: f.relativeTime(new Date(i.expiresAt)) }) : t("family.expired", { time: f.relativeTime(new Date(i.expiresAt)) })}
                    </p>
                  </div>
                  <div className="flex gap-1.5">
                    <button className="btn btn-secondary btn-sm" disabled={busy === `re-${i.id}` || (i.status === "expired" && full)}
                      onClick={() => run(`re-${i.id}`, async () => {
                        const r = await api<{ link: string; channel: string; email: string }>(`/api/household/invitations/${i.id}/regenerate`, { body: {} });
                        setNewLink(r);
                      }, t("family.resendDone"))}>
                      {busy === `re-${i.id}` ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <RefreshCw size={16} aria-hidden />}{t("family.resend")}
                    </button>
                    {i.status === "pending" && (
                      <button className="btn btn-ghost btn-sm text-danger" onClick={() => setConfirm({ kind: "revoke", id: i.id, email: i.email })}>
                        <X size={16} aria-hidden />{t("family.revoke")}</button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {newLink && (
            <div role="status" className="fade-up mt-3 rounded-2xl border border-accent/20 bg-accent-soft p-4 text-sm">
              <p className="font-semibold">{t("family.resendDone")}</p>
              <p className="mt-1">{t("family.shareLink", { email: newLink.email })}</p>
              <p className="muted mt-1">{newLink.channel === "local_outbox" ? t("family.emailLocal") : t("family.emailNotSent")}</p>
              <div className="mt-2 flex gap-2">
                <input readOnly value={newLink.link} className="input min-h-11 font-mono text-xs" aria-label={t("family.linkLabel")} onFocus={(e) => e.currentTarget.select()} />
                <button type="button" className="btn btn-secondary btn-icon" aria-label={t("common.copy")} onClick={() => navigator.clipboard.writeText(newLink.link).then(() => toast.success(t("common.copied")))}>
                  <Copy size={16} aria-hidden /></button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Invite */}
      {isAdmin && (
        <section className="card space-y-3 p-4 sm:p-5" aria-labelledby="invite-h">
          <h2 id="invite-h" className="section-title flex items-center gap-2"><Mail size={20} className="text-accent" aria-hidden />{t("family.invite")}</h2>
          {full && <p className="notice notice-warn">{t("family.full")}</p>}
          <InviteForm disabled={full} />
        </section>
      )}

      {/* Member actions sheet */}
      <Dialog open={!!sheet} onOpenChange={(o) => !o && setSheet(null)} title={sheet ? t("family.actionsFor", { name: sheet.name }) : ""} closeLabel={t("common.close")}>
        {sheet && (
          <div className="grid gap-2">
            <button className="btn btn-secondary justify-start" disabled={!!data.transfer} onClick={() => { setConfirm({ kind: "transfer", m: sheet }); setSheet(null); }}>
              <ShieldCheck size={18} className="text-accent" aria-hidden />{t("family.transfer")}</button>
            <button className="btn btn-secondary justify-start text-danger" onClick={() => { setConfirm({ kind: "remove", m: sheet }); setSheet(null); }}>
              <UserMinus size={18} aria-hidden />{t("family.remove")}</button>
          </div>
        )}
      </Dialog>

      <Confirm open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)} danger={confirm?.kind !== "transfer"}
        title={confirm?.kind === "transfer" ? t("family.transfer") : confirm?.kind === "remove" ? t("family.remove") : t("family.revoke")}
        body={!confirm ? "" : confirm.kind === "transfer" ? t("family.transferPropose", { name: confirm.m.name })
          : confirm.kind === "remove" ? `${t("family.removeConfirm", { name: confirm.m.name })} ${t("family.removeNote")}` : t("family.revokeConfirm", { email: confirm.email })}
        confirmLabel={t("common.confirm")} cancelLabel={t("common.cancel")}
        onConfirm={() => {
          if (!confirm) return;
          if (confirm.kind === "transfer") void propose(confirm.m);
          else if (confirm.kind === "remove") void run(`rm-${confirm.m.id}`, () => api(`/api/household/members/${confirm.m.id}`, { method: "DELETE" }));
          else void run(`rv-${confirm.id}`, () => api(`/api/household/invitations/${confirm.id}`, { method: "DELETE" }));
        }} />

      <ReauthDialog open={!!reauth} onClose={() => setReauth(null)} onDone={async () => { const next = reauth; setReauth(null); if (next) await next().catch((e) => toast.error(err(e))); }} />
    </div>
  );
}

/** Password re-entry for sensitive actions (valid 10 minutes on this session). */
export function ReauthDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => Promise<void> }) {
  const t = useTranslations();
  const err = useErrorText();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | undefined>();
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { setMsg(undefined); onClose(); } }} title={t("family.reauthTitle")} closeLabel={t("common.cancel")}>
      <form className="space-y-4" onSubmit={async (e) => {
        e.preventDefault();
        const password = String(new FormData(e.currentTarget).get("password") ?? "");
        setBusy(true); setMsg(undefined);
        try { await api("/api/auth/reauth", { body: { password } }); await onDone(); }
        catch (x) { setMsg(err(x)); }
        finally { setBusy(false); }
      }}>
        <p className="muted">{t("family.reauthBody")}</p>
        <Field id="reauth-password" name="password" type="password" autoComplete="current-password" required label={t("common.password")} error={msg} />
        <button className="btn btn-primary w-full" disabled={busy}>{busy && <Loader2 size={18} className="animate-spin" aria-hidden />}{t("family.reauthConfirm")}</button>
      </form>
    </Dialog>
  );
}
