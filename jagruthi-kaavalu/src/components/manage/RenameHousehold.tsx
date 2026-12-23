"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2, Pencil } from "lucide-react";
import { api } from "@/lib/client/api";
import { useErrorText } from "@/components/useErrorText";
import { Dialog } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { nameSchema } from "@/lib/schemas/forms";

export function RenameHousehold({ current }: { current: string }) {
  const t = useTranslations();
  const err = useErrorText();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | undefined>();
  return (
    <>
      <button className="btn btn-ghost btn-sm" onClick={() => setOpen(true)} aria-haspopup="dialog"><Pencil size={16} aria-hidden />{t("manage.rename")}</button>
      <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setMsg(undefined); }} title={t("manage.renameTitle")} closeLabel={t("common.cancel")}>
        <form className="space-y-4" noValidate onSubmit={async (e) => {
          e.preventDefault();
          const name = String(new FormData(e.currentTarget).get("name") ?? "");
          if (!nameSchema.safeParse(name).success) return setMsg(t("errors.nameRequired"));
          setBusy(true); setMsg(undefined);
          try { await api("/api/household", { method: "PATCH", body: { name } }); toast.success(t("manage.renamed")); setOpen(false); router.refresh(); }
          catch (x) { setMsg(err(x)); }
          finally { setBusy(false); }
        }}>
          <Field id="household-name" name="name" defaultValue={current} required minLength={2} maxLength={60} label={t("onboarding.householdTitle")} error={msg} autoComplete="off" />
          <button className="btn btn-primary w-full" disabled={busy}>{busy && <Loader2 size={18} className="animate-spin" aria-hidden />}{t("common.save")}</button>
        </form>
      </Dialog>
    </>
  );
}
