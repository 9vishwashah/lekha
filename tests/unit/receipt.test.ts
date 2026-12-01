import { describe, expect, it } from "vitest";
import { receiptFor } from "@/lib/invoices/receipt";
import { receiptEmail } from "@/lib/email/templates";

const invoice = { invoice_no: "INV/2026-27/002", invoice_date: "2026-12-01", grand_total: "1500.00" };
const p1 = { id: "a", receipt_no: "RCPT/2026-27/001", paid_on: "2026-12-02", amount: "500.00", tds_deducted: "0", mode: "upi", reference: null, status: "confirmed", created_at: "2026-12-02T10:00:00Z" };
const p2 = { id: "b", receipt_no: "RCPT/2026-27/002", paid_on: "2026-12-05", amount: "900.00", tds_deducted: "100", mode: "bank_transfer", reference: "UTR1", status: "confirmed", created_at: "2026-12-05T10:00:00Z" };

describe("payment receipt", () => {
  it("shows where the invoice stood right after each payment", () => {
    expect(receiptFor(p1, [p1, p2], invoice)).toMatchObject({ number: "RCPT/2026-27/001", amount: 50000n, receivedToDate: 50000n, balanceAfter: 100000n, reversed: false });
    expect(receiptFor(p2, [p1, p2], invoice)).toMatchObject({ tds: 10000n, receivedToDate: 150000n, balanceAfter: 0n });
  });

  it("a reversed payment's receipt is marked and no longer counts", () => {
    const reversed = { ...p1, status: "reversed" };
    expect(receiptFor(reversed, [reversed, p2], invoice).reversed).toBe(true);
    expect(receiptFor(p2, [reversed, p2], invoice).receivedToDate).toBe(100000n);
  });

  it("the receipt email thanks the client and says when it's paid in full", () => {
    const e = receiptEmail({ business: "VJAS", sender: "Vishwa", clientName: "Neha Shah", receiptNo: "RCPT/2026-27/002", invoiceNo: "INV/2026-27/002", amount: 90000n, paidOn: "2026-12-05", balanceAfter: 0n, url: "https://x.test/api/invoice/t/receipt?no=RCPT" });
    expect(e.subject).toBe("Payment received: ₹900 · Receipt RCPT/2026-27/002 from VJAS");
    expect(e.text).toContain("Thank you!");
    expect(e.text).toContain("Balance due: Nil · paid in full");
    expect(e.html).toContain("View &amp; download receipt");
  });
});
