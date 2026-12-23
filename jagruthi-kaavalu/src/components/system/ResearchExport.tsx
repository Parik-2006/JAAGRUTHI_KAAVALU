"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Download, Loader2 } from "lucide-react";

/** Research CSV export: POST with a stated purpose; the browser downloads the response. */
export function ResearchExport({ range }: { range: string }) {
  const t = useTranslations("plat.rs");
  const tc = useTranslations("common");
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      const purpose = String(new FormData(e.currentTarget).get("purpose") ?? "").trim();
      setBusy(true);
      try {
        const res = await fetch("/api/system/research/export", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ range, purpose }), cache: "no-store" });
        if (!res.ok) { toast.error(tc("errorTitle")); return; }
        const url = URL.createObjectURL(await res.blob());
        const a = Object.assign(document.createElement("a"), { href: url, download: `jk-research-hourly-${range}.csv` });
        a.click(); URL.revokeObjectURL(url);
        router.refresh();
      } finally { setBusy(false); }
    }}>
      <label htmlFor="rs-purpose" className="label">{t("purpose")}</label>
      <textarea id="rs-purpose" name="purpose" required minLength={10} maxLength={300} rows={3} className="input" aria-describedby="rs-purpose-hint" />
      <p id="rs-purpose-hint" className="muted text-xs">{t("purposeHint")}</p>
      <button className="btn btn-primary min-h-11" disabled={busy}>{busy ? <Loader2 size={18} className="animate-spin" aria-hidden /> : <Download size={18} aria-hidden />}{t("exportBtn")}</button>
      <p className="muted text-xs">{t("exportNote")}</p>
    </form>
  );
}
