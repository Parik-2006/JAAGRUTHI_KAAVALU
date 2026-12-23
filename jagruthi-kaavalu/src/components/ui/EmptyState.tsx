import type { ReactNode } from "react";
import { Inbox } from "lucide-react";

/** Empty state. `inline` is a compact row for lists that are usually empty (alerts, history),
 *  so the page does not fill with blank space. Text explains why it is empty; `action` offers a
 *  real next step when there is one. */
export function EmptyState({ title, body, action, icon, compact = false, inline = false }: {
  title: string; body?: string; action?: ReactNode; icon?: ReactNode; compact?: boolean; inline?: boolean;
}) {
  if (inline) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-card border border-line bg-bg-2/70 p-3.5">
        <span className="icon-tile shrink-0 bg-surface text-ink-2">{icon ?? <Inbox aria-hidden size={20} />}</span>
        <div className="min-w-0 flex-1 basis-48">
          <p className="font-semibold leading-snug">{title}</p>
          {body && <p className="muted text-sm">{body}</p>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
    );
  }
  return (
    <div className={`flex flex-col items-center gap-2 rounded-card border border-dashed border-line bg-bg-2/60 text-center ${compact ? "px-5 py-6" : "px-6 py-10"}`}>
      <span className="icon-tile icon-tile-lg bg-surface text-ink-2">{icon ?? <Inbox aria-hidden size={24} />}</span>
      <p className="mt-1 font-semibold">{title}</p>
      {body && <p className="muted max-w-sm text-sm">{body}</p>}
      {action}
    </div>
  );
}
