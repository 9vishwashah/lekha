import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { docFromDraft } from "@/lib/invoices/doc";
import { blankDraft } from "@/lib/invoices/editor";
import { TEMPLATES } from "@/lib/domain/invoice";

vi.mock("server-only", () => ({}));
const { invoicePdf } = await import("@/lib/invoices/pdf");
const { DEFAULT_SETTINGS } = await import("@/lib/server/invoices");

const settings = DEFAULT_SETTINGS("ws", "VJAS");
const base = blankDraft("service", settings, [], "2026-12-16");
const form = (hide: boolean) => ({ ...base, client_name: "Regal", items: [{ ...base.items[0], name: "Website", rate: "1000" }], layout: { hide_total: hide } });

/** The words on the first page, as a PDF reader sees them. */
async function pageText(bytes: Uint8Array) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise;
  const content = await (await doc.getPage(1)).getTextContent();
  return content.items.map((i) => ("str" in i ? i.str : "")).join("").replace(/\s+/g, "");
}

describe("hiding the total", () => {
  it("is off by default and kept on the document", () => {
    expect(docFromDraft(form(false), settings, {}, null).layout.hideTotal).toBe(false);
    const doc = docFromDraft(form(true), settings, {}, null);
    expect(doc.layout.hideTotal).toBe(true);
    expect(doc.grand).toBe(100000n); // the invoice still has its total
  });

  it("leaves the totals off the PDF in every template, and keeps the line amounts", async () => {
    for (const t of TEMPLATES) {
      const shown = await invoicePdf(docFromDraft({ ...form(false), template: t.value }, settings, {}, "INV/1"));
      const hidden = await invoicePdf(docFromDraft({ ...form(true), template: t.value }, settings, {}, "INV/1"));
      expect((await PDFDocument.load(hidden)).getPageCount()).toBe(1);
      const [a, b] = [await pageText(shown), await pageText(hidden)];
      expect(a).toMatch(/GRANDTOTAL|TOTALPAYABLE/);
      expect(a).toContain("Amountinwords");
      expect(b).not.toMatch(/GRANDTOTAL|TOTALPAYABLE|Amountinwords/);
      expect(b).toMatch(/1,000/);
    }
  });
});
