"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { Activity, Bell, History, Home, LifeBuoy, UserRound } from "lucide-react";
import { useStatus } from "./StatusProvider";

const ITEMS = [
  { href: "/app", key: "home", icon: Home },
  { href: "/app/dashboard", key: "dashboard", icon: Activity },
  { href: "/app/alerts", key: "alerts", icon: Bell },
  { href: "/app/history", key: "history", icon: History },
  { href: "/app/help", key: "help", icon: LifeBuoy },
  { href: "/app/profile", key: "profile", icon: UserRound },
] as const;

/** The six household sections (Dashboard = live hardware readings). A fixed bottom bar on phones (with safe-area padding for
 *  gesture bars), a vertical side navigation from tablet width up. The Alerts item carries a
 *  red marker while a possible leak is active; the marker has a text equivalent. */
export function AppNav() {
  const t = useTranslations();
  const path = usePathname();
  const { status } = useStatus();
  const leak = !!status?.activeLeak;
  return (
    <nav aria-label={t("common.mainNav")} data-tour="home-6" className="bottom-nav md:static md:z-auto md:border-0 md:bg-transparent md:p-0 md:shadow-none md:backdrop-blur-none">
      <ul className="mx-auto grid max-w-xl grid-cols-6 px-1 md:max-w-none md:grid-cols-1 md:gap-1 md:px-0">
        {ITEMS.map(({ href, key, icon: Icon }) => {
          const active = href === "/app" ? path === "/app" : path.startsWith(href);
          return (
            <li key={key} className="min-w-0">
              <Link href={href} aria-current={active ? "page" : undefined}
                className={`group relative flex min-h-[var(--nav-h)] min-w-0 flex-col items-center justify-center gap-1 rounded-2xl px-0.5 py-1.5 font-semibold transition-colors
                  md:min-h-12 md:flex-row md:justify-start md:gap-3 md:px-3
                  ${active ? "text-accent-strong md:bg-accent-soft" : "text-ink-2 hover:text-ink md:hover:bg-surface"}`}>
                <span className={`relative flex h-8 w-full max-w-14 items-center justify-center rounded-full transition-colors duration-200 md:h-auto md:w-auto
                  ${active ? "bg-accent-soft md:bg-transparent" : "group-hover:bg-surface md:group-hover:bg-transparent"}`}>
                  <Icon size={22} strokeWidth={active ? 2.4 : 2} aria-hidden />
                  {key === "alerts" && leak && (
                    <span className="absolute right-3 top-0.5 h-2.5 w-2.5 rounded-full bg-danger ring-2 ring-bg-2 md:-right-1 md:-top-1">
                      <span className="sr-only">{t("alerts.active")}</span>
                    </span>
                  )}
                </span>
                <span className="nav-label max-w-full text-center md:text-left">{t(`nav.${key}`)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
