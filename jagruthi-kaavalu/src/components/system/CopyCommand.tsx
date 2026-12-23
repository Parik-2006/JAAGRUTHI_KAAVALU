"use client";
import { useTranslations } from "next-intl";
import { Copy } from "lucide-react";
import { toast } from "sonner";

/** A block of operator commands with a copy button. Commands only: never credentials or connection strings. */
export function CopyCommand({ label, code }: { label: string; code: string }) {
  const t = useTranslations();
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-card bg-surface p-3 pr-12 text-xs" tabIndex={0} role="region" aria-label={label}><code>{code}</code></pre>
      <button type="button" className="btn btn-secondary btn-icon absolute right-1.5 top-1.5" aria-label={`${t("common.copy")}: ${label}`}
        onClick={() => navigator.clipboard.writeText(code.split("\n").filter((l) => l.trim() && !l.trim().startsWith("#")).map((l) => l.replace(/\s+#.*$/, "")).join("\n"))
          .then(() => toast.success(t("common.copied")), () => toast.error(t("common.copyFailed")))}>
        <Copy size={16} aria-hidden />
      </button>
    </div>
  );
}
