"use server";
import { revalidatePath } from "next/cache";
import { clerkClient, currentUser } from "@clerk/nextjs/server";
import { z } from "zod";
import { getMyProfile, getWorkspace, requireUser } from "@/lib/server/context";
import { userDb } from "@/lib/supabase/server";
import { type ActionResult, fail } from "@/lib/server/errors";
import { invoiceLink } from "@/lib/server/invoices";
import { getShareUrl } from "./ledgers";
import { emailConfigured, isEmail, sendEmail } from "@/lib/email/send";
import { balanceOwedEmail, invoiceEmail, paymentReminderEmail, receiptEmail } from "@/lib/email/templates";
import { docWords } from "@/lib/domain/invoice";
import { receiptFor } from "@/lib/invoices/receipt";
import { appUrl } from "@/lib/env";
import { toPaise } from "@/lib/domain/money";
import { clientNetBalance } from "@/lib/server/client-balance";

const uuid = z.string().uuid();

async function senderIdentity() {
  const [user, profile] = await Promise.all([currentUser(), getMyProfile()]);
  return { name: profile?.full_name || user?.fullName || "Lekha user", email: user?.primaryEmailAddress?.emailAddress ?? null };
}

async function businessName(db: Awaited<ReturnType<typeof userDb>>, workspaceId: string, fallback: string) {
  const { data } = await db.from("invoice_settings").select("business_name").eq("workspace_id", workspaceId).maybeSingle();
  return (data?.business_name as string | null) || fallback;
}

/**
 * "Send reminder" on a client's page, with their statement link. They owe you: a payment reminder.
 * You owe them: a balance update saying what you owe. All square: nothing to send.
 */
export async function sendClientReminder(contractorId: string, note?: string, newEmail?: string): Promise<ActionResult> {
  const ctx = await getWorkspace();
  if (!emailConfigured()) return { ok: false, error: "Email is not set up yet. Add RESEND_API_KEY and EMAIL_FROM on the server." };
  const id = uuid.parse(contractorId);
  const message = z.string().trim().max(500).optional().parse(note);
  const typed = newEmail?.trim().toLowerCase() || null;
  if (typed && !isEmail(typed)) return { ok: false, error: "Enter a valid email address" };
  const { data: c } = await ctx.db.from("contractors").select("id, name, email, linked_user_id").eq("id", id).eq("workspace_id", ctx.workspace.id).maybeSingle();
  if (!c) return { ok: false, error: "Client not found" };

  // Where it goes: an address typed now, else the one on their card, else the email they signed up
  // to Lekha with (looked up here, never shown to you).
  let to: string | null = typed ?? (isEmail(c.email) ? c.email : null);
  let viaLekha = false;
  if (!to && c.linked_user_id) {
    try {
      const user = await (await clerkClient()).users.getUser(c.linked_user_id as string);
      to = user.primaryEmailAddress?.emailAddress ?? null;
      viaLekha = Boolean(to);
    } catch {
      to = null;
    }
  }
  if (!isEmail(to)) return { ok: false, error: `Enter ${c.name}'s email address` };

  // The same figure as the top of their page, including what they added in their own Lekha.
  const balance = await clientNetBalance(ctx.db, ctx.workspace.id, ctx.userId, id);
  if (balance === 0n) return { ok: false, error: `You and ${c.name} are all square. Nothing to send.` };
  const limited = await ctx.db.rpc("note_client_reminder", { p_contractor: id, p_email: typed });
  if (limited.error) return fail(limited.error);

  // Their statement link: the account with them (expenses and payments) first, then a party ledger.
  const { data: ledgers } = await ctx.db
    .from("ledgers")
    .select("id, is_direct")
    .eq("workspace_id", ctx.workspace.id)
    .eq("contractor_id", id)
    .order("is_direct", { ascending: false });
  let statementUrl: string | null = null;
  for (const l of ledgers ?? []) {
    statementUrl = await getShareUrl(l.id as string);
    if (statementUrl) break;
  }
  const [me, business] = await Promise.all([senderIdentity(), businessName(ctx.db, ctx.workspace.id, ctx.workspace.name)]);
  const theyOwe = balance > 0n;
  const params = { business, sender: me.name, clientName: c.name, balance, note: message, statementUrl };
  const email = theyOwe ? paymentReminderEmail(params) : balanceOwedEmail(params);
  const sent = await sendEmail(to, email, { replyTo: me.email, fromName: business, tag: theyOwe ? "payment_reminder" : "balance_update" });
  if (!sent.ok) return { ok: false, error: sent.error };
  revalidatePath(`/contractors/${id}`);
  const what = theyOwe ? "Reminder" : "Balance update";
  return { ok: true, message: viaLekha ? `${what} emailed to ${c.name}'s Lekha email` : `${what} emailed to ${to}` };
}

/** Monthly statement email for one client, on or off. */
export async function setClientMonthlyStatement(contractorId: string, on: boolean): Promise<ActionResult> {
  const ctx = await getWorkspace();
  const { error } = await ctx.db.rpc("set_client_monthly_statement", { p_contractor: uuid.parse(contractorId), p_on: on });
  if (error) return fail(error);
  revalidatePath(`/contractors/${contractorId}`);
  return { ok: true, message: on ? "Monthly statement on: they get it on the 1st" : "Monthly statement off" };
}

/** Your own email settings. */
export async function setEmailPrefs(prefs: { newActivity?: boolean; monthly?: boolean }): Promise<ActionResult> {
  await requireUser();
  const db = await userDb();
  const { error } = await db.rpc("set_my_email_prefs", { p_new_activity: prefs.newActivity ?? null, p_monthly: prefs.monthly ?? null });
  if (error) return fail(error);
  revalidatePath("/settings");
  return { ok: true, message: "Email settings saved" };
}

/** "Email invoice": sends the invoice link to the client's email address. */
export async function emailInvoice(invoiceId: string, to?: string): Promise<ActionResult> {
  const ctx = await getWorkspace();
  if (!emailConfigured()) return { ok: false, error: "Email is not set up yet. Add RESEND_API_KEY and EMAIL_FROM on the server." };
  const id = uuid.parse(invoiceId);
  const { data: i } = await ctx.db
    .from("invoices")
    .select("id, status, invoice_no, invoice_type, client_name, client_contact, client_email, grand_total, amount_received, due_date, seller_snapshot, layout")
    .eq("id", id)
    .maybeSingle();
  if (!i) return { ok: false, error: "Invoice not found" };
  if (i.status !== "issued") return { ok: false, error: "Issue the invoice first" };
  const address = (to?.trim() || i.client_email) as string | null;
  if (!isEmail(address)) return { ok: false, error: "Add the client's email address" };
  const url = await invoiceLink(ctx.db, id);
  if (!url) return { ok: false, error: "This invoice's link is off or expired. Turn the link on first." };
  const me = await senderIdentity();
  const business = (i.seller_snapshot as { business_name?: string } | null)?.business_name || ctx.workspace.name;
  const total = toPaise(String(i.grand_total));
  const email = invoiceEmail({
    business,
    sender: me.name,
    clientName: (i.client_contact as string | null) || (i.client_name as string),
    invoiceNo: i.invoice_no as string,
    total,
    balance: total - toPaise(String(i.amount_received)),
    dueDate: i.due_date as string | null,
    url,
    type: i.invoice_type as string,
    hideTotal: Boolean((i.layout as { hide_total?: boolean } | null)?.hide_total),
  });
  const sent = await sendEmail(address, email, { replyTo: me.email, fromName: business, tag: "invoice", idempotencyKey: `invoice:${id}:${address}:${new Date().toISOString().slice(0, 13)}` });
  if (!sent.ok) return { ok: false, error: sent.error };
  await ctx.db.rpc("mark_invoice_shared", { p_invoice: id });
  revalidatePath(`/invoices/${id}`);
  return { ok: true, message: `${docWords(i.invoice_type as string).Noun} emailed to ${address}` };
}

/** "Email receipt": the thank-you receipt for one payment, with a link to its PDF. */
export async function emailReceipt(invoiceId: string, paymentId: string, to?: string): Promise<ActionResult> {
  const ctx = await getWorkspace();
  if (!emailConfigured()) return { ok: false, error: "Email is not set up yet. Add RESEND_API_KEY and EMAIL_FROM on the server." };
  const id = uuid.parse(invoiceId);
  const pid = uuid.parse(paymentId);
  const [{ data: i }, { data: payments }] = await Promise.all([
    ctx.db.from("invoices").select("id, invoice_no, invoice_date, grand_total, client_name, client_contact, client_email, seller_snapshot").eq("id", id).maybeSingle(),
    ctx.db.from("invoice_payments").select("id, receipt_no, paid_on, amount, tds_deducted, mode, reference, status, created_at").eq("invoice_id", id),
  ]);
  const payment = (payments ?? []).find((p) => p.id === pid);
  if (!i || !payment?.receipt_no) return { ok: false, error: "Receipt not found" };
  if (payment.status !== "confirmed") return { ok: false, error: "This payment was reversed, so its receipt is no longer valid." };
  const address = (to?.trim() || i.client_email) as string | null;
  if (!isEmail(address)) return { ok: false, error: "Add the client's email address" };
  const link = await invoiceLink(ctx.db, id);
  const token = link ? new URL(link).pathname.split("/")[2] : null;
  const url = token ? `${appUrl()}/invoice/${token}/receipt?no=${encodeURIComponent(payment.receipt_no)}` : null;
  const r = receiptFor(payment, payments ?? [], i);
  const me = await senderIdentity();
  const business = (i.seller_snapshot as { business_name?: string } | null)?.business_name || ctx.workspace.name;
  const email = receiptEmail({
    business,
    sender: me.name,
    clientName: (i.client_contact as string | null) || (i.client_name as string),
    receiptNo: payment.receipt_no,
    invoiceNo: i.invoice_no as string | null,
    amount: r.amount,
    paidOn: payment.paid_on,
    balanceAfter: r.balanceAfter,
    url,
  });
  const sent = await sendEmail(address, email, { replyTo: me.email, fromName: business, tag: "receipt", idempotencyKey: `receipt:${pid}:${address}` });
  if (!sent.ok) return { ok: false, error: sent.error };
  return { ok: true, message: `Receipt emailed to ${address}` };
}
