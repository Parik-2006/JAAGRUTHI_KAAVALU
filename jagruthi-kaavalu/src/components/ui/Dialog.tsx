"use client";
import * as D from "@radix-ui/react-dialog";
import { useRef, type ReactNode } from "react";
import { X } from "lucide-react";

export function Dialog({ open, onOpenChange, title, children, closeLabel }: { open: boolean; onOpenChange: (o: boolean) => void; title: string; children: ReactNode; closeLabel: string }) {
  // These dialogs are opened programmatically (no Radix Trigger), so remember which element had
  // focus when the dialog opened and give focus back to it on close (WCAG 2.4.3). Captured during
  // render because Radix moves focus into the dialog in a child effect that runs first.
  const opener = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current && typeof document !== "undefined") opener.current = document.activeElement as HTMLElement | null;
  wasOpen.current = open;
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fade-in fixed inset-0 z-40 bg-ink/45 backdrop-blur-[2px]" />
        <D.Content className="fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[min(calc(100vw-2rem),460px)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-panel border border-line bg-bg-2 p-5 shadow-raised sm:p-6"
          onCloseAutoFocus={(e) => {
            const el = opener.current;
            if (el && el !== document.body && document.contains(el)) { e.preventDefault(); el.focus(); }
          }}>
          <div className="mb-3 flex items-start justify-between gap-4">
            <D.Title className="text-lg font-bold">{title}</D.Title>
            <D.Close className="btn btn-ghost btn-icon -m-2 text-ink-2" aria-label={closeLabel}><X size={20} aria-hidden /></D.Close>
          </div>
          <D.Description asChild><div>{children}</div></D.Description>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

/** Small confirm dialog used for destructive actions. */
export function Confirm({ open, onOpenChange, title, body, confirmLabel, cancelLabel, onConfirm, danger }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: string; body: string; confirmLabel: string; cancelLabel: string; onConfirm: () => void; danger?: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title} closeLabel={cancelLabel}>
      <p className="muted mb-5">{body}</p>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button className="btn btn-secondary" onClick={() => onOpenChange(false)}>{cancelLabel}</button>
        <button className={`btn ${danger ? "btn-danger" : "btn-primary"}`} onClick={() => { onConfirm(); onOpenChange(false); }}>{confirmLabel}</button>
      </div>
    </Dialog>
  );
}
