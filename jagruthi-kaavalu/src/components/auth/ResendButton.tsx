"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2, RotateCw } from "lucide-react";
import { api } from "@/lib/client/api";
import { useErrorText } from "@/components/useErrorText";
export function ResendButton() {
  const t = useTranslations("auth");
  const e = useErrorText();
  const [busy, setBusy] = useState(false);
  return (
    <button className="btn btn-soft w-full" disabled={busy} onClick={() => { setBusy(true); api("/api/auth/resend", { body: {} }).then(() => toast.success(t("resent")), (x) => toast.error(e(x))).finally(() => setBusy(false)); }}>
      {busy ? <Loader2 size={18} className="animate-spin" aria-hidden /> : <RotateCw size={18} aria-hidden />}{t("resend")}
    </button>
  );
}
