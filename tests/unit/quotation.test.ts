import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { docWords, invoiceShareMessage, invoiceStatus } from "@/lib/domain/invoice";
import { docFromDraft, metaRows } from "@/lib/invoices/doc";
import { blankDraft } from "@/lib/invoices/editor";
import { invoiceEmail } from "@/lib/email/templates";
import { TEMPLATES } from "@/lib/domain/invoice";
import type { InvoiceSettings, PaymentProfile } from "@/lib/server/invoices";

vi.mock("server-only", () => ({}));
const { invoicePdf } = await import("@/lib/invoices/pdf");
const { DEFAULT_SETTINGS } = await import("@/lib/server/invoices");

const settings: InvoiceSettings = { ...DEFAULT_SETTINGS("ws", "VJAS"), gst_registered: true, state_code: "27" };
const profile = { id: "p", label: "HDFC", upi_id: "vjas@ybl", bank_account: "50200101095482" } as PaymentProfile;
const draft = () => ({ ...blankDraft("quotation", settings, [profile], "2026-12-11"), client_name: "Regal", items: [{ ...blankDraft("quotation", settings, [], "2026-12-11").items[0], name: "Website", rate: "1000", tax_rate: "18" }] });
const payment = { upi: { id: "vjas@ybl", dynamic: true }, bank: { account: "50200101095482" } };

describe("quotations", () => {
  it("start valid for 15 days, with GST, and keep the payment profile for their invoice", () => {
    const d = draft();
    expect(d).toMatchObject({ invoice_type: "quotation", due_date: "2026-12-26", gst_enabled: true, payment_config: { profile_id: "p" } });
  });

  it("read as a quotation and show payment details for the advance, with no amount in the UPI QR", () => {
    const doc = docFromDraft(draft(), settings, payment, null);
    expect(doc.heading).toBe("QUOTATION");
    expect(doc.payment.bank?.account).toBe("50200101095482");
    expect(doc.payment.upi?.link).toMatch(/^upi:\/\/pay\?pa=vjas%40ybl/);
    expect(doc.payment.upi?.link).not.toContain("am=");
    expect(doc.grand).toBe(118000n);
    expect(metaRows(doc).map((r) => r.label).slice(0, 3)).toEqual(["Quotation No.", "Date", "Valid until"]);
    expect(metaRows(docFromDraft({ ...draft(), invoice_type: "service" }, settings, payment, null)).map((r) => r.label).slice(0, 3)).toEqual(["Invoice No.", "Date", "Due"]);
  });

  it("make a PDF in every template", async () => {
    for (const t of TEMPLATES) {
      const pdf = await PDFDocument.load(await invoicePdf(docFromDraft({ ...draft(), template: t.value }, settings, payment, "QT/2026-27/001")));
      expect(pdf.getPageCount()).toBe(1);
    }
  });

  it("expire rather than go overdue; accepted wins over expired", () => {
    const row = { status: "issued" as const, invoice_type: "quotation", grand_total: "1000", amount_received: "0", due_date: "2026-12-10", sent_at: null, first_viewed_at: null };
    expect(invoiceStatus(row, "2026-12-10")).toBe("issued");
    expect(invoiceStatus(row, "2026-12-11")).toBe("expired");
    expect(invoiceStatus({ ...row, accepted: true }, "2026-12-11")).toBe("accepted");
  });

  it("are shared as a price, not a bill", () => {
    const p = { clientName: "Neha", business: "VJAS", invoiceNo: "QT/2026-27/001", total: 100000n, dueDate: "2026-12-26", url: "https://x.test/invoice/t", type: "quotation" };
    const text = invoiceShareMessage(p);
    expect(text).toContain("Quotation No: QT/2026-27/001");
    expect(text).toContain("Valid until:");
    expect(text).not.toMatch(/invoice no|payment|due/i);
    const email = invoiceEmail({ ...p, sender: "Vishwa", balance: 100000n });
    expect(email.subject).toMatch(/^Quotation QT/);
    expect(email.text).not.toMatch(/\bpay\b|\bdue\b/i);
    expect(docWords("gst").Noun).toBe("Invoice");
  });
});
