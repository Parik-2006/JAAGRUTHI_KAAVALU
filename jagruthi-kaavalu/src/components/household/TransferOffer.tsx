"use client";
import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Crown, Loader2 } from "lucide-react";
import { api } from "@/lib/client/api";
import { useErrorText } from "@/components/useErrorText";

/** Shown to a member who has been asked to become the household administrator. Accepting
 *  reloads the whole app (one navigation) so every screen picks up the new role. */
export function TransferOffer({ offer }: { offer: { id: string; fromName: string; expiresAt: string } }) {
  const t = useTranslations("transfer");
  const f = useFormatter();
  const err = useErrorText();
  const [busy, setBusy] = useState<"yes" | "no" | null>(null);
  const answer = async (accept: boolean) => {
    setBusy(accept ? "yes" : "no");
    try {
      await api(`/api/household/transfers/${offer.id}`, { body: { accept } });
      toast.success(accept ? t("accepted") : t("declined"));
      window.location.assign("/app");
    } catch (e) { toast.error(err(e)); setBusy(null); }
  };
  return (
    <section className="card fade-up border-gold/50 p-4" aria-labelledby="offer-h">
      <div className="flex items-start gap-3">
        <span className="icon-tile bg-gold-soft text-gold-text"><Crown size={20} aria-hidden /></span>
        <div className="min-w-0 flex-1">
          <h2 id="offer-h" className="font-bold">{t("offerTitle")}</h2>
          <p className="muted mt-0.5 text-sm">{t("offerBody", { name: offer.fromName })}</p>
          <p className="mt-1 text-xs text-gold-text">{t("until", { time: f.dateTime(new Date(offer.expiresAt), { dateStyle: "medium", timeStyle: "short" }) })}</p>
        </div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => answer(false)}>{busy === "no" && <Loader2 size={16} className="animate-spin" aria-hidden />}{t("decline")}</button>
        <button className="btn btn-primary btn-sm" disabled={!!busy} onClick={() => answer(true)}>{busy === "yes" && <Loader2 size={16} className="animate-spin" aria-hidden />}{t("accept")}</button>
      </div>
    </section>
  );
}
