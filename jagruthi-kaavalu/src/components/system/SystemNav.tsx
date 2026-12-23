"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Activity, BarChart3, Bell, Cpu, FileText, FlaskConical, Gauge, Home, LayoutDashboard, Menu, Microscope, Radio, ShieldCheck, Wrench, Beaker, Brain, LineChart } from "lucide-react";
import { Dialog } from "@/components/ui/Dialog";

export type NavLabels = {
  title: string; role: string; menu: string; close: string; groupPlatform: string; groupEngineering: string;
  items: Record<string, string>;
};

const PLATFORM = [
  ["overview", "/system", LayoutDashboard], ["households", "/system/households", Home], ["devices", "/system/devices", Cpu],
  ["analytics", "/system/analytics", BarChart3], ["notifications", "/system/notifications", Bell], ["research", "/system/research", Microscope],
  ["activity", "/system/activity", ShieldCheck], ["reports", "/system/reports", FileText], ["health", "/system/health", Gauge],
] as const;
const ENGINEERING = [
  ["telemetry", "/system/telemetry", Radio], ["analysis", "/system/analysis", LineChart], ["events", "/system/events", Activity],
  ["lab", "/system/lab", FlaskConical], ["simulation", "/system/simulation", Beaker], ["aiml", "/system/aiml", Brain],
] as const;

const active = (path: string, href: string) => (href === "/system" ? path === "/system" : path === href || path.startsWith(`${href}/`));

function Links({ labels, path, onNavigate }: { labels: NavLabels; path: string; onNavigate?: () => void }) {
  const row = (key: string, href: string, Icon: typeof Home) => {
    const on = active(path, href);
    return (
      <li key={href}>
        <Link href={href} onClick={onNavigate} aria-current={on ? "page" : undefined}
          className={`flex min-h-11 items-center gap-3 rounded-xl px-3 text-[0.95rem] font-medium transition-colors ${on ? "bg-accent text-[var(--text-on-accent)] shadow-sm" : "text-ink hover:bg-accent-soft"}`}>
          <Icon size={18} aria-hidden className="shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]">{labels.items[key] ?? key}</span>
        </Link>
      </li>
    );
  };
  return (
    <>
      <p className="muted px-3 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide">{labels.groupPlatform}</p>
      <ul className="space-y-0.5">{PLATFORM.map(([k, h, I]) => row(k, h, I))}</ul>
      <p className="muted mt-4 flex items-center gap-1.5 px-3 pb-1 text-xs font-semibold uppercase tracking-wide"><Wrench size={12} aria-hidden />{labels.groupEngineering}</p>
      <ul className="space-y-0.5">{ENGINEERING.map(([k, h, I]) => row(k, h, I))}</ul>
    </>
  );
}

/** Platform-management navigation: a sticky sidebar on large screens; on phones and tablets a
 *  compact bar naming the current section, with an accessible menu (dialog) of all sections.
 *  Deliberately separate from the household bottom navigation. */
export function SystemNav({ labels }: { labels: NavLabels }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const current = [...PLATFORM, ...ENGINEERING].find(([, h]) => active(path, h));
  return (
    <>
      <aside className="hidden lg:block print:hidden" aria-label={labels.title}>
        <nav className="sticky top-[calc(var(--header-h)+1rem)] max-h-[calc(100dvh-var(--header-h)-2rem)] overflow-y-auto rounded-panel border border-line bg-bg-2 p-2 shadow-sm" aria-label={labels.title}>
          <p className="flex items-center gap-2 px-3 pb-2 pt-1 text-sm font-semibold text-accent-strong"><ShieldCheck size={16} aria-hidden />{labels.role}</p>
          <Links labels={labels} path={path} />
        </nav>
      </aside>
      <div className="sticky top-[var(--header-h)] z-20 -mx-3 mb-2 flex items-center gap-2 border-b border-line bg-bg/95 px-3 py-2 backdrop-blur lg:hidden print:hidden">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-2.5 py-1 text-xs font-semibold text-accent-strong"><ShieldCheck size={14} aria-hidden />{labels.role}</span>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold" aria-live="polite">{current ? labels.items[current[0]] : ""}</span>
        <button type="button" className="btn btn-secondary btn-sm min-h-11" onClick={() => setOpen(true)} aria-haspopup="dialog">
          <Menu size={18} aria-hidden />{labels.menu}
        </button>
      </div>
      <Dialog open={open} onOpenChange={setOpen} title={labels.menu} closeLabel={labels.close}>
        <nav aria-label={labels.title}><Links labels={labels} path={path} onNavigate={() => setOpen(false)} /></nav>
      </Dialog>
    </>
  );
}
