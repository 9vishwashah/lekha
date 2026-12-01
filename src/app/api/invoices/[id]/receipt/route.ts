import { auth } from "@clerk/nextjs/server";
import { userDb } from "@/lib/supabase/server";
import { getInvoice, recordOf } from "@/lib/server/invoices";
import { docFromRecord, type PaymentSnapshot } from "@/lib/invoices/doc";
import { receiptPdf } from "@/lib/invoices/pdf";
import { receiptFor } from "@/lib/invoices/receipt";
import { downloadName } from "@/lib/invoices/files";
import { isUuid } from "@/lib/server/queries";

export const runtime = "nodejs";

/** The receipt PDF for one payment, for members of the invoice's workspace (RLS decides). */
export async function GET(request: Request, ctx: RouteContext<"/api/invoices/[id]/receipt">) {
  const { userId } = await auth();
  if (!userId) return new Response("Sign in to download", { status: 401 });
  const { id } = await ctx.params;
  const url = new URL(request.url);
  const paymentId = url.searchParams.get("payment") ?? "";
  if (!isUuid(id) || !isUuid(paymentId)) return new Response("Not found", { status: 404 });
  const db = await userDb();
  const data = await getInvoice(db, id);
  if (!data) return new Response("Not found", { status: 404 });
  const { invoice: i, items, payments } = data;
  const payment = payments.find((p) => p.id === paymentId);
  if (!payment || !payment.receipt_no) return new Response("Not found", { status: 404 });
  const payview = ((await db.rpc("invoice_payment_view", { p_id: id })).data as PaymentSnapshot | null) ?? {};
  const doc = docFromRecord(recordOf(i, items, i.seller_snapshot ?? {}, payview), null);
  const pdf = await receiptPdf(doc, receiptFor(payment, payments, i));
  const inline = url.searchParams.get("inline") === "1";
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${downloadName(payment.receipt_no)}.pdf"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
