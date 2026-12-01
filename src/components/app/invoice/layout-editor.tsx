"use client";
/* eslint-disable @next/next/no-img-element -- uploaded letterhead preview */
import { useRef, useTransition } from "react";
import { toast } from "sonner";
import { Eye, EyeOff, FileImage, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { uploadBrandImage } from "@/app/(app)/actions/invoices";
import { FIXED_COLUMNS, LETTERHEAD_DEFAULTS, brandUrl, standardColumns, type ColumnKey, type InvoiceDoc, type InvoiceLayout } from "@/lib/invoices/doc";
import type { EditorState } from "@/lib/invoices/editor";
import { cn } from "@/lib/cn";

type SetForm = (p: Partial<EditorState>) => void;

const A4_WIDTH = 1240; // A4 at 150 dpi: sharp in print, small enough to upload
const MAX_BYTES = 850 * 1024;

/** A letterhead becomes one A4-shaped JPEG: from an image as is, from a PDF its first page. */
async function toLetterheadJpeg(file: File): Promise<File> {
  const canvas = document.createElement("canvas");
  canvas.width = A4_WIDTH;
  canvas.height = Math.round((A4_WIDTH * 297) / 210);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
    const pdfjs = await import("pdfjs-dist");
    if (!pdfjs.GlobalWorkerOptions.workerSrc) pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: canvas.width / base.width });
    // Draw the page at full width; an A4 letterhead fills the canvas exactly.
    const off = document.createElement("canvas");
    off.width = Math.ceil(viewport.width);
    off.height = Math.ceil(viewport.height);
    const octx = off.getContext("2d")!;
    octx.fillStyle = "#fff";
    octx.fillRect(0, 0, off.width, off.height);
    await page.render({ canvasContext: octx, viewport, canvas: off }).promise;
    ctx.drawImage(off, 0, 0, canvas.width, canvas.height);
    await doc.destroy();
  } else {
    const bitmap = await createImageBitmap(file);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
  }
  for (const quality of [0.86, 0.78, 0.7, 0.6, 0.5]) {
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", quality));
    if (blob && blob.size <= MAX_BYTES) return new File([blob], "letterhead.jpg", { type: "image/jpeg" });
  }
  throw new Error("That letterhead is too detailed to upload. Try a simpler image.");
}

/** Your own letterhead behind the page: Lekha then draws only the bill-to, table and totals. */
export function LetterheadCard({ form, set, lastLetterhead }: { form: EditorState; set: SetForm; lastLetterhead: string | null }) {
  const input = useRef<HTMLInputElement>(null);
  const [pending, start] = useTransition();
  const layout = form.layout ?? {};
  const current = layout.letterhead ?? null;
  const update = (patch: Partial<InvoiceLayout>) => set({ layout: { ...layout, ...patch } });

  const upload = (file: File) =>
    start(async () => {
      try {
        const jpeg = await toLetterheadJpeg(file);
        const body = new FormData();
        body.set("file", jpeg);
        body.set("field", "letterhead");
        const res = await uploadBrandImage(body);
        if (!res.ok) return void toast.error(res.error);
        update({ letterhead: res.data!.path, top: layout.top ?? LETTERHEAD_DEFAULTS.top, bottom: layout.bottom ?? LETTERHEAD_DEFAULTS.bottom });
        toast.success("Letterhead added. Adjust the space for its header and footer.");
      } catch (e) {
        toast.error((e as Error).message || "That file could not be read");
      }
    });

  return (
    <div className="flex flex-col gap-3 rounded-[var(--radius-card)] bg-surface p-4 ring-1 ring-inset ring-line/70">
      <div>
        <div className="font-semibold">Your letterhead</div>
        <p className="text-[14px] text-ink-2">
          Use your own designed page (with your logo, address and footer) as the background. Lekha then prints only the bill-to, table and totals in the
          middle.
        </p>
      </div>
      <div className="flex items-center gap-3">
        <div className="flex h-24 w-[68px] shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white ring-1 ring-inset ring-line">
          {current ? <img src={brandUrl(current) ?? ""} alt="Letterhead" className="size-full object-cover" /> : <FileImage className="size-6 text-ink-3" />}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={() => input.current?.click()}>
            {pending ? "Preparing…" : current ? "Change" : "Upload image or PDF"}
          </Button>
          {!current && lastLetterhead && (
            <Button type="button" size="sm" variant="ghost" onClick={() => update({ letterhead: lastLetterhead, top: layout.top ?? LETTERHEAD_DEFAULTS.top, bottom: layout.bottom ?? LETTERHEAD_DEFAULTS.bottom })}>
              Use my letterhead
            </Button>
          )}
          {current && (
            <Button type="button" size="sm" variant="ghost" onClick={() => update({ letterhead: null })}>
              Remove
            </Button>
          )}
        </div>
        <input
          ref={input}
          type="file"
          accept="image/png,image/jpeg,application/pdf"
          className="sr-only"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) upload(f);
          }}
        />
      </div>
      {current && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Slider label="Space for its header" value={layout.top ?? LETTERHEAD_DEFAULTS.top} max={45} onChange={(v) => update({ top: v })} />
          <Slider label="Space for its footer" value={layout.bottom ?? LETTERHEAD_DEFAULTS.bottom} max={35} onChange={(v) => update({ bottom: v })} />
          <p className="text-[13px] text-ink-3 sm:col-span-2">Watch the preview: the table should start just below your header and stop above your footer.</p>
        </div>
      )}
    </div>
  );
}

function Slider({ label, value, max, onChange }: { label: string; value: number; max: number; onChange: (v: number) => void }) {
  return (
    <label className="flex flex-col gap-1 text-[14px]">
      <span className="flex justify-between font-medium text-ink-2">
        {label}
        <span className="num text-ink">{value}%</span>
      </span>
      <input type="range" min={0} max={max} step={1} value={value} onChange={(e) => onChange(Number(e.target.value))} className="accent-[#1d1d1b]" />
    </label>
  );
}

/** Rename the table's columns or hide the ones this invoice doesn't need. */
export function ColumnsCard({ form, set, doc }: { form: EditorState; set: SetForm; doc: InvoiceDoc }) {
  const layout = form.layout ?? {};
  const cols = layout.columns ?? {};
  const update = (key: ColumnKey, patch: { label?: string; hidden?: boolean }) => {
    const next = { ...cols, [key]: { ...cols[key], ...patch } };
    const changes: Partial<EditorState> = { layout: { ...layout, columns: next } };
    // Without a quantity column each line is simply its amount, so quantities become 1.
    if (key === "qty" && patch.hidden) changes.items = form.items.map((x) => ({ ...x, quantity: "1" }));
    set(changes);
  };
  return (
    <section className="flex flex-col gap-2 rounded-[var(--radius-card)] bg-surface p-4 ring-1 ring-inset ring-line/70">
      <div>
        <div className="font-semibold">Table columns</div>
        <p className="text-[14px] text-ink-2">Rename a column or hide it. Hide Qty and Rate for a simple description-and-amount invoice.</p>
      </div>
      <ul className="flex flex-col gap-2">
        {standardColumns(doc).map((c) => {
          const fixed = FIXED_COLUMNS.includes(c.key);
          const hidden = !fixed && Boolean(cols[c.key]?.hidden);
          return (
            <li key={c.key} className={cn("flex items-center gap-2", hidden && "opacity-60")}>
              <input
                aria-label={`Name for the ${c.label} column`}
                value={cols[c.key]?.label ?? ""}
                placeholder={c.label}
                maxLength={30}
                onChange={(e) => update(c.key, { label: e.target.value })}
                className="h-11 min-w-0 flex-1 rounded-[var(--radius-field)] bg-white px-3 text-[15px] ring-1 ring-inset ring-line focus:outline-none focus:ring-2 focus:ring-ink"
              />
              {fixed ? (
                <span className="inline-flex h-11 w-[92px] items-center justify-center gap-1 text-[13px] text-ink-3" title="This column always shows">
                  <Lock className="size-3.5" /> Always
                </span>
              ) : (
                <Button type="button" size="sm" variant={hidden ? "secondary" : "ghost"} className="w-[92px]" onClick={() => update(c.key, { hidden: !hidden })} aria-pressed={!hidden}>
                  {hidden ? <EyeOff className="size-4" /> : <Eye className="size-4" />} {hidden ? "Hidden" : "Shown"}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
