"use client";
import { useEffect } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { RotateCcw, ServerCrash } from "lucide-react";

/** Phase 5.1: root error boundary for pages without their own (the household and platform analytics
 *  areas keep theirs). An honest message, a retry and a way home; the technical detail goes to the
 *  console, never to the page. */
export default function RootError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations("common");
  useEffect(() => { console.error(error); }, [error]);
  return (
    <main id="main" className="mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center p-6">
      <div role="alert" className="card w-full space-y-3 p-5 text-center">
        <ServerCrash size={28} className="mx-auto text-ink-2" aria-hidden />
        <h1 className="section-title">{t("errorTitle")}</h1>
        <p className="muted text-sm">{t("errorBody")}</p>
        <div className="flex flex-wrap justify-center gap-2">
          <button type="button" className="btn btn-primary btn-sm" onClick={reset}><RotateCcw size={16} aria-hidden />{t("retry")}</button>
          <Link href="/" className="btn btn-soft btn-sm">{t("goHome")}</Link>
        </div>
      </div>
    </main>
  );
}
