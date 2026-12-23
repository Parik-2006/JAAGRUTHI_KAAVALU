"use client";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { api } from "@/lib/client/api";
export function RetentionButton() {
  const t = useTranslations("sys"); const router = useRouter();
  return <button className="btn btn-secondary min-h-11 px-3 text-sm" onClick={async () => { const r = await api<{ deleted: number }>("/api/system/retention", { body: {} }); toast.success(`${r.deleted}`); router.refresh(); }}>{t("retention")}</button>;
}
