"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Bell, FlaskConical, History, Home, RotateCcw, UserRound } from "lucide-react";
import { api } from "@/lib/client/api";

const TOURS = [["home", "/app", Home], ["alerts", "/app/alerts", Bell], ["history", "/app/history", History], ["profile", "/app/profile", UserRound]] as const;

/** Replay any page tour (each page offers "Show me around"), open practice missions, or reset
 *  all tours so they start once more automatically. */
export function TutorialControls() {
  const t = useTranslations();
  const router = useRouter();
  return (
    <div className="space-y-3">
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {TOURS.map(([k, href, Icon]) => (
          <li key={k}><Link href={href} className="btn btn-secondary btn-sm w-full justify-start"><Icon size={16} aria-hidden className="text-accent" />{t(`nav.${k}`)}</Link></li>
        ))}
        <li><Link href="/app/practice" className="btn btn-secondary btn-sm w-full justify-start"><FlaskConical size={16} aria-hidden className="text-info" />{t("help.practiceTitle")}</Link></li>
      </ul>
      <button className="btn btn-ghost btn-sm" onClick={async () => { await api("/api/me/tutorials", { method: "DELETE" }); toast.success(t("help.resetDone")); router.refresh(); }}>
        <RotateCcw size={16} aria-hidden />{t("help.resetAll")}
      </button>
    </div>
  );
}
