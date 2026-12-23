"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
export function Tabs({ items, tourId }: { items: { href: string; label: string }[]; tourId?: string }) {
  const path = usePathname();
  const active = [...items].sort((a, b) => b.href.length - a.href.length).find((i) => path === i.href || path.startsWith(i.href + "/"))?.href;
  return (
    // Tabs wrap instead of scrolling sideways, so no section is ever hidden off-screen on a phone.
    <nav className="pb-1" data-tour={tourId}>
      <ul className="flex flex-wrap gap-1 rounded-2xl bg-surface p-1">
        {items.map((i) => (
          <li key={i.href}><Link href={i.href} aria-current={active === i.href ? "page" : undefined}
            className={`flex min-h-11 items-center whitespace-nowrap rounded-xl px-3 sm:px-3.5 text-sm font-semibold transition-colors ${active === i.href ? "bg-bg-2 text-accent-strong shadow-[var(--shadow-sm)]" : "text-ink-2 hover:bg-surface-2 hover:text-ink"}`}>{i.label}</Link></li>
        ))}
      </ul>
    </nav>
  );
}
