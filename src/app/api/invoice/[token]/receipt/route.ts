import { anonDb } from "@/lib/supabase/server";
import { allow, clientKey } from "@/lib/server/rate-limit";
import { isTokenShape } from "@/lib/server/shared";
import { loadPublicInvoice, publicDoc } from "@/lib/server/invoices";
import { receiptPdf } from "@/lib/invoices/pdf";
import { downloadName } from "@/lib/invoices/files";
import { toPaise } from "@/lib/domain/money";

export const runtime = "nodejs";

/** Public, read-only: one payment receipt of the invoice this token opens (?no=RCPT/2026-27/001). */
export async function GET(request: Request, ctx: RouteContext<"/api/invoice/[token]/receipt">) {
  if (!allow(await clientKey("invoice-receipt"), 20, 60_000)) return new Response("Too many requests", { status: 429 });
  const { token } = await ctx.params;
  const url = new URL(request.url);
  const no = (url.searchParams.get("no") ?? "").slice(0, 80);
  if (!isTokenShape(token) || !no) return new Response("Not found", { status: 404 });
  const [invoice, receipt] = await Promise.all([loadPublicInvoice(token), anonDb().rpc("get_public_receipt", { p_token: token, p_receipt: no })]);
  const r = receipt.data as {
    receipt_no: string; paid_on: string; amount: number | string; tds_deducted: number | string; mode: string | null; reference: string | null;
    status: string; received_to_date: number | string; balance_after: number | string;
  } | null;
  if (!invoice || !r) return new Response("This receipt is not available", { status: 404 });
  const doc = publicDoc(invoice, token);
  const pdf = await receiptPdf(
    { ...doc, digitalUrl: null },
    {
      number: r.receipt_no,
      date: r.paid_on,
      amount: toPaise(String(r.amount)),
      tds: toPaise(String(r.tds_deducted ?? 0)),
      mode: r.mode,
      reference: r.reference,
      invoiceNo: invoice.invoice_no,
      invoiceDate: invoice.invoice_date,
      invoiceTotal: doc.grand,
      receivedToDate: toPaise(String(r.received_to_date)),
      balanceAfter: toPaise(String(r.balance_after)),
      reversed: r.status !== "confirmed",
    },
  );
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${url.searchParams.get("inline") === "1" ? "inline" : "attachment"}; filename="${downloadName(r.receipt_no)}.pdf"`,
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
