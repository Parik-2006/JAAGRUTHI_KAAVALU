"use client";
import { useEffect, useState } from "react";
import { DoorOpen, Phone, RefreshCw, WifiOff } from "lucide-react";

export type OfflineText = {
  title: string; noLive: string; leaveFirstTitle: string; leaveFirst: string; leakTitle: string; steps: string[];
  numbers: { n: string; label: string }[]; retry: string; language: string; sources: string; prototype: string;
};
const NAMES = { en: "English", kn: "ಕನ್ನಡ", hi: "हिन्दी" } as const;
type L = keyof typeof NAMES;

/** Offline safety guide (P5-17). All three languages are embedded in the precached page, so the guide works
 *  in the person's language with no network: the choice comes from the app's language cookie, and can be
 *  changed here. It shows no device status, because none can be known offline. */
export function OfflineGuide({ text }: { text: Record<L, OfflineText> }) {
  const [lang, setLang] = useState<L>("en");
  useEffect(() => {
    const m = document.cookie.match(/(?:^|;\s*)jk_locale=(en|kn|hi)/);
    const saved = (() => { try { return localStorage.getItem("jk-locale"); } catch { return null; } })();
    const l = (m?.[1] ?? saved ?? "en") as L;
    if (l in NAMES) setLang(l);
  }, []);
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  const t = text[lang];
  const choose = (l: L) => { setLang(l); try { localStorage.setItem("jk-locale", l); } catch { /* storage unavailable */ } };
  return (
    <div className="space-y-4" data-testid="offline-guide" data-lang={lang}>
      <div role="group" aria-label={t.language} className="segmented">
        {(Object.keys(NAMES) as L[]).map((l) => (
          <button key={l} type="button" lang={l} aria-pressed={l === lang} aria-current={l === lang ? "true" : undefined} onClick={() => choose(l)}>{NAMES[l]}</button>
        ))}
      </div>
      <div className="notice notice-warn"><WifiOff size={18} className="mt-0.5 shrink-0" aria-hidden /><span><span className="block font-semibold">{t.title}</span>{t.noLive}</span></div>
      <p className="flex items-start gap-3 rounded-panel bg-danger px-4 py-3.5 font-bold leading-snug text-white">
        <DoorOpen size={24} className="mt-0.5 shrink-0" aria-hidden /><span><span className="block text-lg">{t.leaveFirstTitle}</span><span className="block font-semibold">{t.leaveFirst}</span></span>
      </p>
      <section className="overflow-hidden rounded-panel border-2 border-danger/40 bg-danger-soft" aria-labelledby="off-leak">
        <h1 id="off-leak" className="bg-danger px-4 py-3 font-bold text-white">{t.leakTitle}</h1>
        <ol className="space-y-2 p-4">{t.steps.map((s, i) => (
          <li key={i} className="flex gap-3"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-danger text-sm font-bold text-white" aria-hidden>{i + 1}</span><span className="pt-0.5">{s}</span></li>
        ))}</ol>
      </section>
      <ul className="grid gap-2 sm:grid-cols-2">
        {t.numbers.map((x, i) => (
          <li key={x.n} className={i === 0 ? "sm:col-span-2" : ""}>
            <a href={`tel:${x.n}`} className={`card card-link flex min-h-14 items-center gap-3 p-3 ${i === 0 ? "border-danger/30" : ""}`}>
              <span className={`icon-tile ${i === 0 ? "bg-danger text-white" : ""}`}><Phone size={18} aria-hidden /></span>
              <span><span className="block text-lg font-bold">{x.n}</span><span className="muted block text-sm">{x.label}</span></span>
            </a>
          </li>
        ))}
      </ul>
      <button type="button" className="btn btn-secondary w-full" onClick={() => window.location.assign("/app")}><RefreshCw size={18} aria-hidden />{t.retry}</button>
      <p className="muted text-xs">{t.sources}</p>
      <p className="muted text-center text-xs">{t.prototype}</p>
    </div>
  );
}
