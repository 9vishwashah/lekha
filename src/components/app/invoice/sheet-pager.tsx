"use client";
import { useLayoutEffect, useRef } from "react";

const PAGE = 1123;

/**
 * Pages for a sheet printed on your own letterhead. The letterhead repeats every A4 page; this keeps
 * each block (marked data-flow) out of the letterhead's header and footer by moving a block that
 * would cross them to the top of the next page, as the PDF does. Table rows move with their cells'
 * top padding, other blocks with a top margin.
 */
export function SheetPager({ top, bottom }: { top: number; bottom: number }) {
  const ref = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const sheet = ref.current?.parentElement;
    if (!sheet) return;
    const head = Math.round(top * PAGE);
    const foot = Math.round(bottom * PAGE);
    const room = PAGE - head - foot;
    let busy = false;

    const reset = (el: HTMLElement) => {
      const targets = el.tagName === "TR" ? (Array.from(el.children) as HTMLElement[]) : [el];
      for (const t of targets) {
        if (t.dataset.pushed === undefined) continue;
        if (el.tagName === "TR") t.style.paddingTop = t.dataset.pushed;
        else t.style.marginTop = t.dataset.pushed;
        delete t.dataset.pushed;
      }
    };
    const push = (el: HTMLElement, by: number) => {
      const targets = el.tagName === "TR" ? (Array.from(el.children) as HTMLElement[]) : [el];
      for (const t of targets) {
        const prop = el.tagName === "TR" ? "paddingTop" : "marginTop";
        const computed = parseFloat(getComputedStyle(t)[prop]) || 0;
        t.dataset.pushed = t.style[prop];
        t.style[prop] = `${computed + by}px`;
      }
    };

    const layout = () => {
      if (busy) return;
      busy = true;
      const units = Array.from(sheet.querySelectorAll<HTMLElement>("[data-flow]"));
      units.forEach(reset);
      sheet.style.minHeight = `${PAGE}px`;
      const origin = () => sheet.getBoundingClientRect();
      for (const el of units) {
        const box = origin();
        const scale = box.width / 794 || 1;
        const r = el.getBoundingClientRect();
        const y0 = (r.top - box.top) / scale;
        const h = r.height / scale;
        const page = Math.floor(y0 / PAGE);
        const start = page * PAGE + head;
        const end = (page + 1) * PAGE - foot;
        if (y0 < start) push(el, start - y0);
        else if (y0 + h > end && h <= room) push(el, (page + 1) * PAGE + head - y0);
      }
      const height = sheet.scrollHeight;
      sheet.style.minHeight = `${Math.max(1, Math.ceil((height - 1) / PAGE)) * PAGE}px`;
      requestAnimationFrame(() => (busy = false));
    };

    layout();
    const ro = new ResizeObserver(() => layout());
    ro.observe(sheet);
    document.fonts?.ready.then(layout).catch(() => {});
    return () => {
      ro.disconnect();
      Array.from(sheet.querySelectorAll<HTMLElement>("[data-flow]")).forEach(reset);
    };
  });

  return <span ref={ref} hidden />;
}
