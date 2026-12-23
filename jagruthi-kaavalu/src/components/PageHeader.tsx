import type { ReactNode } from "react";
export function PageHeader({ title, subtitle, children, tour }: { title: string; subtitle?: string; children?: ReactNode; tour?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-start gap-x-2 gap-y-1">
      <div className="min-w-0 flex-1">
        <h1 className="text-2xl font-bold leading-tight sm:text-[1.75rem]">{title}</h1>
        {subtitle && <p className="muted mt-1">{subtitle}</p>}
      </div>
      {(children || tour) && <div className="flex shrink-0 items-center gap-2">{children}{tour}</div>}
    </div>
  );
}
