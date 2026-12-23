import Link from "next/link";
import { BrandLogo } from "./BrandLogo";

/** Compact brand lock-up for the application header: logo, product name and the current
 *  household (or area) as a quiet second line. */
export function AppBrand({ href, name, context }: { href: string; name: string; context?: string | null }) {
  return (
    <Link href={href} className="-ml-1 flex min-w-0 items-center gap-2 rounded-xl p-0.5 pr-2">
      {/* 46px CSS from the 256px file: the shield and its lettering stay crisp on 2-3x screens */}
      <BrandLogo size={46} src256 decorative priority className="h-[46px] w-[46px] shrink-0" />
      <span className="min-w-0 leading-tight">
        {/* Allowed to wrap onto two short lines instead of truncating on 320px screens */}
        <span className="line-clamp-2 text-[0.9rem] font-bold leading-[1.15] text-brand sm:text-[0.95rem]">{name}</span>
        {/* the accessible name is the visible text (WCAG 2.5.3); the separator is for screen readers */}
        {context && <><span className="sr-only"> — </span><span className="block truncate text-xs font-medium text-ink-2">{context}</span></>}
      </span>
    </Link>
  );
}
