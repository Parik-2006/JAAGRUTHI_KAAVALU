import type { Page } from "@playwright/test";

/** Real browser measurements for layout regressions (not screenshots):
 *  - document scroll width vs. viewport width;
 *  - every chart SVG inside its chart card (figure);
 *  - every card inside the viewport;
 *  - elements whose text overflows their own box (clipped / spilling labels). */
export async function measureLayout(page: Page) {
  // Phase 5.1: measure against the device width the test set, not clientWidth, which a mobile browser
  // widens (zooming out) when the page overflows; layoutZoomedOut names that case
  const device = page.viewportSize()?.width ?? 0;
  return page.evaluate((device) => {
    const layout = document.documentElement.clientWidth;
    const vw = device > 0 ? Math.min(layout, device) : layout;
    const r = (e: Element) => e.getBoundingClientRect();
    const chartsOutside: string[] = [];
    document.querySelectorAll("figure").forEach((fig, i) => {
      const f = r(fig);
      fig.querySelectorAll("svg.recharts-surface").forEach((svg) => {
        const s = r(svg);
        if (s.left < f.left - 1 || s.right > f.right + 1) chartsOutside.push(`figure#${i} "${fig.querySelector("figcaption")?.textContent?.slice(0, 40)}": svg ${Math.round(s.width)}px in card ${Math.round(f.width)}px`);
      });
      fig.querySelectorAll(".recharts-legend-wrapper").forEach((lg) => {
        const s = r(lg);
        if (s.left < f.left - 1 || s.right > f.right + 1) chartsOutside.push(`figure#${i}: legend ${Math.round(s.width)}px outside card`);
      });
    });
    const cardsOutside: string[] = [];
    document.querySelectorAll("#main .card, #main figure").forEach((c) => {
      const b = r(c);
      if (b.width > 0 && (b.left < -1 || b.right > vw + 1)) cardsOutside.push(`${c.tagName.toLowerCase()} "${(c.textContent ?? "").trim().slice(0, 40)}": ${Math.round(b.left)}..${Math.round(b.right)} > ${vw}`);
    });
    // innermost elements that reach past the viewport (to name the culprit when the page overflows)
    const offenders: string[] = [];
    document.querySelectorAll("body *").forEach((e) => {
      const b = r(e);
      if (b.width === 0 || b.right <= vw + 1) return;
      if ([...e.children].some((c) => r(c).right > vw + 1)) return;
      if (offenders.length < 6) offenders.push(`${e.tagName.toLowerCase()}.${String((e as HTMLElement).className).slice(0, 60)} "${(e.textContent ?? "").trim().slice(0, 30)}" right=${Math.round(b.right)}`);
    });
    // text that spills out of its own box (invisible to bounding boxes): e.g. an unbreakable word
    // wider than its card. Scroll containers are excluded (their overflow is intended).
    const textSpill: string[] = [];
    document.querySelectorAll("#main *").forEach((e) => {
      const el = e as HTMLElement;
      if (!(el instanceof HTMLElement) || el.clientWidth === 0) return;
      const ox = getComputedStyle(el).overflowX;
      if (ox === "auto" || ox === "scroll" || ox === "hidden" || ox === "clip") return;
      if (el.closest(".scroll-x, .recharts-wrapper, [role='region']")) return;
      if (el.scrollWidth > el.clientWidth + 2 && r(el).right + (el.scrollWidth - el.clientWidth) > vw + 1 && textSpill.length < 6)
        textSpill.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 50)} "${(el.textContent ?? "").trim().slice(0, 30)}" spills ${el.scrollWidth - el.clientWidth}px`);
    });
    const main = document.querySelector("#main") ?? document.body;
    const layoutZoomedOut = layout > vw + 1 ? [`layout viewport widened to ${layout}px on a ${vw}px screen`] : [];
    return { viewport: vw, scrollWidth: Math.max(document.documentElement.scrollWidth, layout), mainWidth: Math.round(r(main).width), chartsOutside, cardsOutside, offenders: [...layoutZoomedOut, ...offenders], textSpill };
  }, device);
}
