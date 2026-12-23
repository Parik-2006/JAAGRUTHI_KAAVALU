"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Accessibility, DoorOpen, Info, Loader2, LockKeyhole, LogOut } from "lucide-react";
import { api } from "@/lib/client/api";
import { disablePushHere, signOutClient } from "@/lib/client/push";
import { useErrorText } from "@/components/useErrorText";
import { Confirm } from "@/components/ui/Dialog";
import { NotificationSettings } from "@/components/profile/NotificationSettings";
import { InstallCard } from "@/components/profile/InstallCard";

type Prefs = { notifyPush: boolean; largeText: boolean; reducedMotion: boolean; notifyInfo: boolean; notifyConnectivity: boolean };

/** Profile sections (Phase 5, P5-20): notifications, accessibility, privacy, install, app, account. */
export function ProfileClient({ prefs, isAdmin, vapidKey, version }: { prefs: Prefs; isAdmin: boolean; vapidKey: string; version: string }) {
  const t = useTranslations();
  const err = useErrorText();
  const router = useRouter();
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const setPref = (body: Record<string, boolean>) => api("/api/me", { method: "PATCH", body }).then(() => router.refresh(), (e) => toast.error(err(e)));
  const privacy = t.raw("p5.profile.privacyItems") as string[];
  const Switch = ({ label, checked, k }: { label: string; checked: boolean; k: "largeText" | "reducedMotion" }) => (
    <label className="flex min-h-14 cursor-pointer items-center justify-between gap-4 rounded-xl py-1">
      <span className="font-medium">{label}</span>
      <input type="checkbox" role="switch" className="peer sr-only" defaultChecked={checked} onChange={(e) => setPref({ [k]: e.target.checked })} data-testid={`pref-${k}`} />
      <span aria-hidden className="relative h-7 w-12 shrink-0 rounded-full bg-line-strong/60 transition-colors after:absolute after:left-1 after:top-1 after:h-5 after:w-5 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:bg-accent peer-checked:after:translate-x-5 peer-focus-visible:outline peer-focus-visible:outline-3 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[color:var(--focus)]" />
    </label>
  );

  return (
    <>
      <NotificationSettings vapidKey={vapidKey} prefs={{ notifyPush: prefs.notifyPush, notifyInfo: prefs.notifyInfo, notifyConnectivity: prefs.notifyConnectivity }} />
      <section className="card p-4 sm:p-5" aria-labelledby="a11y-h" data-tour="profile-2">
        <h2 id="a11y-h" className="section-title mb-2 flex items-center gap-2"><Accessibility size={20} className="text-accent" aria-hidden />{t("p5.profile.accessibility")}</h2>
        <Switch label={t("profile.largeText")} checked={prefs.largeText} k="largeText" />
        <Switch label={t("p5.profile.reducedMotion")} checked={prefs.reducedMotion} k="reducedMotion" />
      </section>
      <section className="card p-4 sm:p-5" aria-labelledby="priv-h" data-tour="profile-3">
        <h2 id="priv-h" className="section-title mb-2 flex items-center gap-2"><LockKeyhole size={20} className="text-accent" aria-hidden />{t("p5.profile.privacy")}</h2>
        <ul className="list-disc space-y-1.5 pl-5 text-sm">{privacy.map((p, i) => <li key={i}>{p}</li>)}</ul>
      </section>
      <InstallCard />
      <section className="card space-y-2 p-4 sm:p-5" aria-labelledby="acct-h">
        <h2 id="acct-h" className="section-title mb-1">{t("profile.account")}</h2>
        <button className="btn btn-secondary w-full" disabled={signingOut} data-testid="sign-out" onClick={async () => {
          setSigningOut(true);
          await signOutClient();
          window.location.assign("/");
        }}>{signingOut ? <Loader2 size={18} className="animate-spin" aria-hidden /> : <LogOut size={18} aria-hidden />}{t("auth.logout")}</button>
        <p className="muted text-center text-xs">{t("p5.profile.signOutNote")}</p>
        <button className="btn btn-ghost w-full text-danger hover:bg-danger-soft" onClick={() => setLeaveOpen(true)}><DoorOpen size={18} aria-hidden />{t("profile.leave")}</button>
      </section>
      <p className="muted flex items-start justify-center gap-1.5 text-center text-xs"><Info size={13} className="mt-0.5 shrink-0" aria-hidden />{t("p5.profile.app")} {version} · {t("meta.prototype")}</p>
      <Confirm open={leaveOpen} onOpenChange={setLeaveOpen} danger title={t("profile.leave")} body={isAdmin ? `${t("profile.leaveConfirm")} ${t("errors.TRANSFER_REQUIRED")} ${t("profile.leaveNote")}` : `${t("profile.leaveConfirm")} ${t("profile.leaveNote")}`}
        confirmLabel={t("profile.leave")} cancelLabel={t("common.cancel")}
        onConfirm={async () => { try { await disablePushHere().catch(() => {}); await api("/api/household/leave", { body: {} }); window.location.assign("/onboarding"); } catch (e) { toast.error(err(e)); } }} />
    </>
  );
}

