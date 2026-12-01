"use client";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Check, Download, Mail, MessageCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { Money } from "@/components/ui/amount";
import { emailReceipt } from "@/app/(app)/actions/email";
import { formatINR, toPaise } from "@/lib/domain/money";
import { formatDate } from "@/lib/domain/dates";
import { whatsappLink, whatsappNumber } from "@/lib/whatsapp";

export interface ReceiptContext {
  /** The invoice's public link, from which the client's receipt link is made. */
  url: string | null;
  invoiceNo: string;
  clientName: string;
  phone: string | null;
  email: string | null;
  business: string;
}

export interface ReceiptPayment {
  id: string;
  receipt_no: string;
  amount: string;
  paid_on: string;
}

/** The client's receipt page (blue tick, Download receipt), through the invoice's public link. */
export function publicReceiptUrl(invoiceUrl: string | null, receiptNo: string) {
  if (!invoiceUrl) return null;
  const u = new URL(invoiceUrl);
  const token = u.pathname.split("/")[2];
  return token ? `${u.origin}/invoice/${token}/receipt?no=${encodeURIComponent(receiptNo)}` : null;
}

/** "Receipt ready": download it, send it on WhatsApp, or email it. Opens after recording a payment. */
export function ReceiptSheet({ invoiceId, payment, ctx, fresh, onClose }: { invoiceId: string; payment: ReceiptPayment; ctx: ReceiptContext; fresh?: boolean; onClose: () => void }) {
  const [pending, start] = useTransition();
  const [to, setTo] = useState(ctx.email ?? "");
  const [emailing, setEmailing] = useState(false);
  const amount = toPaise(payment.amount);
  const link = publicReceiptUrl(ctx.url, payment.receipt_no);
  const first = ctx.clientName.trim().split(/\s+/)[0] || "there";
  const message = [
    `Hi ${first},`,
    "",
    `Thank you! We've received your payment of *${formatINR(amount)}* on ${formatDate(payment.paid_on)} against invoice ${ctx.invoiceNo}.`,
    "",
    link ? `Your receipt (${payment.receipt_no}): ${link}` : `Receipt no.: ${payment.receipt_no}`,
    "",
    `– ${ctx.business}`,
  ].join("\n");

  return (
    <Sheet open onClose={onClose} title={fresh ? "Payment recorded" : `Receipt ${payment.receipt_no}`} description={fresh ? `Receipt ${payment.receipt_no} is ready` : formatDate(payment.paid_on)}>
      <div className="flex flex-col gap-4 pb-2">
        <div className="flex flex-col items-center gap-2 rounded-[28px] bg-in-soft px-5 py-6 text-center">
          <span className="inline-flex size-14 items-center justify-center rounded-full bg-in text-white">
            <Check className="size-8" strokeWidth={3} />
          </span>
          <div className="display text-2xl font-extrabold">Thank you!</div>
          <Money value={amount} className="display text-4xl font-extrabold text-in" />
          <div className="text-[14px] text-ink-2">
            received from {ctx.clientName} · {payment.receipt_no}
          </div>
        </div>
        <a
          href={`/api/invoices/${invoiceId}/receipt?payment=${payment.id}`}
          className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-ink px-5 font-semibold text-surface"
        >
          <Download className="size-4" /> Download receipt PDF
        </a>
        <div className="grid grid-cols-2 gap-2">
          <a
            href={whatsappLink(message, whatsappNumber(ctx.phone))}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-surface px-4 font-medium ring-1 ring-inset ring-line"
          >
            <MessageCircle className="size-4" /> WhatsApp
          </a>
          <Button variant="secondary" onClick={() => setEmailing((v) => !v)}>
            <Mail className="size-4" /> Email
          </Button>
        </div>
        {!link && <p className="text-[13px] text-ink-3">Turn on the invoice’s link to include a download link for the client.</p>}
        {emailing && (
          <div className="flex flex-col gap-2 rounded-2xl bg-surface p-3 ring-1 ring-inset ring-line">
            <label className="flex flex-col gap-1 text-[14px]">
              <span className="font-medium text-ink-2">Client email</span>
              <input
                type="email"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                maxLength={200}
                autoComplete="email"
                className="h-11 rounded-[var(--radius-field)] bg-white px-3 text-[16px] ring-1 ring-inset ring-line focus:outline-none focus:ring-2 focus:ring-ink"
              />
            </label>
            <Button
              disabled={pending || !to.trim()}
              onClick={() =>
                start(async () => {
                  const res = await emailReceipt(invoiceId, payment.id, to);
                  if (!res.ok) return void toast.error(res.error);
                  toast.success(res.message ?? "Receipt emailed");
                  setEmailing(false);
                })
              }
            >
              {pending ? "Sending…" : "Send receipt email"}
            </Button>
          </div>
        )}
      </div>
    </Sheet>
  );
}
