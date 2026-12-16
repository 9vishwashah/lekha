import { describe, expect, it, vi } from "vitest";
import { docFromDraft, docGroups, sectionTotals } from "@/lib/invoices/doc";
import { blankDraft } from "@/lib/invoices/editor";
import { TEMPLATES, invoiceShareMessage } from "@/lib/domain/invoice";
import { invoiceEmail } from "@/lib/email/templates";

vi.mock("server-only", () => ({}));
const { invoicePdf } = await import("@/lib/invoices/pdf");
const { DEFAULT_SETTINGS } = await import("@/lib/server/invoices");

const settings = DEFAULT_SETTINGS("ws", "VJAS");
const base = blankDraft("quotation", settings, [], "2026-12-16");
const line = (name: string, rate: string, section: string) => ({ ...base.items[0], name, rate, section });
const form = (layout: Record<string, boolean>) => ({
  ...base,
  client_name: "Regal",
  // Out of order on purpose: sections show together, in the order they first appear.
  items: [line("Website build", "100000", "One time"), line("Hosting", "9000", "Quarterly"), line("Logo", "15000", "One time"), line("Support", "6000", "Quarterly")],
  layout,
});

async function pdfText(bytes: Uint8Array) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise;
  const content = await (await doc.getPage(1)).getTextContent();
  return content.items.map((i) => ("str" in i ? i.str : "")).join("").replace(/\s+/g, "");
}

describe("sections", () => {
  it("group lines in the order they first appear, with each section's total", () => {
    const doc = docFromDraft(form({ section_totals: true }), settings, {}, null);
    expect(docGroups(doc).map((g) => [g.name, g.items.map((i) => i.name), g.total])).toEqual([
      ["One time", ["Website build", "Logo"], 11500000n],
      ["Quarterly", ["Hosting", "Support"], 1500000n],
    ]);
    expect(docGroups(doc).flatMap((g) => g.items.map((i) => i.n))).toEqual([1, 2, 3, 4]);
    expect(sectionTotals(docFromDraft(form({}), settings, {}, null))).toEqual([]);
    expect(docGroups(docFromDraft({ ...form({}), items: [line("A", "1", "")] }, settings, {}, null))).toMatchObject([{ name: null }]);
  });

  it("print headings and section totals without the grand total, in every template", async () => {
    for (const t of TEMPLATES) {
      const text = await pdfText(await invoicePdf(docFromDraft({ ...form({ hide_total: true, section_totals: true }), template: t.value }, settings, {}, "QT/1")));
      expect(text).toMatch(/ONE\s*TIME/i);
      expect(text).toContain("₹1,15,000Onetimetotal");
      expect(text).toContain("₹15,000Quarterlytotal");
      expect(text).not.toMatch(/GRANDTOTAL|TOTALPAYABLE|1,30,000/);
    }
  });

  it("keep a hidden total out of the WhatsApp message and the email", () => {
    const p = { clientName: "Neha", business: "VJAS", invoiceNo: "QT/1", total: 13000000n, dueDate: null, url: "https://x.test/i/t", type: "quotation" };
    expect(invoiceShareMessage(p)).toContain("1,30,000");
    expect(invoiceShareMessage({ ...p, hideTotal: true })).not.toContain("Amount");
    const email = invoiceEmail({ ...p, sender: "V", balance: 13000000n, hideTotal: true });
    expect(email.subject + email.text).not.toContain("1,30,000");
    // An invoice still says what is due.
    const bill = invoiceEmail({ ...p, type: "service", sender: "V", balance: 13000000n, hideTotal: true });
    expect(bill.text).toContain("1,30,000");
    expect(bill.text).not.toMatch(/\bTotal\b/);
  });
});
