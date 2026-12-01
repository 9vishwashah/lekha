import { toPaise, type Paise } from "@/lib/domain/money";
import type { ReceiptInfo } from "./pdf";

interface PaymentLike {
  id?: string;
  receipt_no: string | null;
  paid_on: string;
  amount: string | number;
  tds_deducted?: string | number | null;
  mode: string | null;
  reference: string | null;
  status: string;
  created_at?: string;
}

/**
 * The receipt for one payment, with where the invoice stood right after it: everything confirmed
 * up to and including this payment (in date order) counts as received.
 */
export function receiptFor(
  payment: PaymentLike,
  all: PaymentLike[],
  invoice: { invoice_no: string | null; invoice_date: string; grand_total: string | number },
): ReceiptInfo {
  const key = (p: PaymentLike) => `${p.paid_on}|${p.created_at ?? ""}|${p.id ?? ""}`;
  const upTo = all.filter((p) => p.status === "confirmed" && key(p) <= key(payment));
  const settled = (p: PaymentLike) => toPaise(String(p.amount)) + toPaise(String(p.tds_deducted ?? 0));
  const received = upTo.reduce<Paise>((t, p) => t + settled(p), 0n);
  const total = toPaise(String(invoice.grand_total));
  return {
    number: payment.receipt_no ?? "—",
    date: payment.paid_on,
    amount: toPaise(String(payment.amount)),
    tds: toPaise(String(payment.tds_deducted ?? 0)),
    mode: payment.mode,
    reference: payment.reference,
    invoiceNo: invoice.invoice_no,
    invoiceDate: invoice.invoice_date,
    invoiceTotal: total,
    receivedToDate: received,
    balanceAfter: total > received ? total - received : 0n,
    reversed: payment.status !== "confirmed",
  };
}
