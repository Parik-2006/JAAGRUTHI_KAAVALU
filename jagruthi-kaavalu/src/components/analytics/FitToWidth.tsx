"use client";
import { useLayoutEffect, useRef, type ReactNode } from "react";

/** Shows a fixed-width A4 sheet scaled down to the screen width (never up), so the preview fits
 *  a phone without sideways scrolling. Print media resets the zoom to 1 (globals.css), so the
 *  printed page always uses true A4 dimensions, from phones and desktops alike. */
export function FitToWidth({ width, children }: { width: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => { el.style.zoom = String(Math.min(1, (document.documentElement.clientWidth - 16) / width)); };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [width]);
  return <div ref={ref} className="a4-zoom" data-print-preview>{children}</div>;
}
