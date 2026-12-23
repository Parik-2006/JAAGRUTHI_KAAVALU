"use client";
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { CheckCircle2, Download, Smartphone } from "lucide-react";
import { canPromptInstall, isStandalone, onInstallChange, platformHint, promptInstall } from "@/lib/client/install";

/** Install guidance (P5-18): installed / install button (when the browser offers one) / platform steps. */
export function InstallCard() {
  const t = useTranslations("p5.profile.install");
  const [s, setS] = useState<{ standalone: boolean; canPrompt: boolean; platform: "ios" | "android" | "other" } | null>(null);
  useEffect(() => {
    const read = () => setS({ standalone: isStandalone(), canPrompt: canPromptInstall(), platform: platformHint() });
    read();
    return onInstallChange(read);
  }, []);
  return (
    <section className="card p-4 sm:p-5" aria-labelledby="install-h" data-tour="profile-4" data-testid="install-card">
      <h2 id="install-h" className="section-title mb-2 flex items-center gap-2"><Smartphone size={20} className="text-accent" aria-hidden />{t("title")}</h2>
      {!s ? null : s.standalone ? <p className="notice notice-ok"><CheckCircle2 size={18} className="mt-0.5 shrink-0" aria-hidden />{t("installed")}</p> : (
        <div className="space-y-2 text-sm">
          {s.canPrompt && <button type="button" className="btn btn-primary w-full" onClick={async () => {
            const r = await promptInstall();
            if (r === "accepted") toast.success(t("accepted")); else if (r === "dismissed") toast(t("dismissed"));
          }}><Download size={18} aria-hidden />{t("button")}</button>}
          <p data-platform={s.platform}>{s.platform === "ios" ? t("ios") : s.platform === "android" ? t("android") : t("other")}</p>
        </div>
      )}
    </section>
  );
}
