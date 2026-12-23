"use client";
import { useEffect } from "react";
import { useTranslations } from "next-intl";
import { RotateCcw, ServerCrash } from "lucide-react";

/** Error boundary for the management pages: an honest message and a retry, never stale or
 *  made-up figures. The technical detail goes to the console, not to the page. */
export default function ManageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations("an");
  useEffect(() => { console.error(error); }, [error]);
  return (
    <div role="alert" className="card space-y-3 p-5 text-center">
      <ServerCrash size={28} className="mx-auto text-ink-2" aria-hidden />
      <h2 className="section-title">{t("errorTitle")}</h2>
      <p className="muted text-sm">{t("errorBody")}</p>
      <button className="btn btn-primary btn-sm mx-auto" onClick={reset}><RotateCcw size={16} aria-hidden />{t("retry")}</button>
    </div>
  );
}
