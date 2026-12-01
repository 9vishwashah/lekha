/* eslint-disable @next/next/no-img-element -- business logos are small public images */
import type { Metadata } from "next";
import Link from "next/link";
import { Check, FileText, Mail, MessageCircle, Phone } from "lucide-react";
import { anonDb } from "@/lib/supabase/server";
import { allow, clientKey } from "@/lib/server/rate-limit";
import { loadInvoiceCard, loadPublicInvoice, publicDoc } from "@/lib/server/invoices";
import { formatINR, toPaise } from "@/lib/domain/money";
import { formatDate } from "@/lib/domain/dates";
import { paymentModeLabel } from "@/lib/types";
import { brandUrl, onColor, OG_SIZE } from "@/lib/invoices/doc";
import { whatsappNumber } from "@/lib/whatsapp";
import { appUrl } from "@/lib/env";
import { Logo } from "@/components/app/logo";
import { Confetti } from "@/components/app/confetti";
import { SetupRequired, missingConfig } from "@/components/app/setup-required";
import { DownloadButton } from "../client";

export const dynamic = "force-dynamic";

const base: Metadata = { title: "Payment receipt", robots: { index: false, follow: false }, referrer: "no-referrer" };

interface Receipt {
  receipt_no: string;
  paid_on: string;
  amount: number | string;
  tds_deducted: number | string;
  mode: string | null;
  reference: string | null;
  status: string;
  received_to_date: number | string;
  balance_after: number | string;
}

const receiptNo = async (props: PageProps<"/invoice/[token]/receipt">) => {
  const sp = (await props.searchParams) as Record<string, string | undefined>;
  return (sp.no ?? "").slice(0, 80);
};

/** The WhatsApp preview: a blue tick, "Payment received", the amount and who it is from. */
export async function generateMetadata(props: PageProps<"/invoice/[token]/receipt">): Promise<Metadata> {
  const { token } = await props.params;
  const no = await receiptNo(props);
  const [card, receipt] = no ? await Promise.all([loadInvoiceCard(token), anonDb().rpc("get_public_receipt", { p_token: token, p_receipt: no })]) : [null, null];
  const r = receipt?.data as Receipt | null | undefined;
  if (!card || !r) return base;
  const business = card.business ?? "Lekha";
  const amount = formatINR(toPaise(String(r.amount)));
  const title = `✓ Payment received · ${business}`;
  const description = `${amount} received with thanks. Receipt ${r.receipt_no} for invoice ${card.invoice_no}.`;
  const images = [{ url: `${appUrl()}/invoice/${token}/receipt/card?no=${encodeURIComponent(r.receipt_no)}&v=${r.status}`, width: OG_SIZE.width, height: OG_SIZE.height, type: "image/png", alt: title }];
  return { ...base, title, description, openGraph: { title, description, siteName: business, type: "website", images }, twitter: { card: "summary_large_image", title, description, images } };
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-[var(--radius-card)] bg-surface p-5 ring-1 ring-inset ring-line/70 sm:p-6">
      <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-wide text-ink-3">{title}</h2>
      {children}
    </section>
  );
}

function Unavailable() {
  return (
    <div className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center gap-6 px-4">
      <Logo />
      <h1 className="display text-5xl font-extrabold">This receipt is not available</h1>
      <p className="text-lg text-ink-2">Ask the business that sent it for a new link.</p>
    </div>
  );
}

/** A payment receipt, opened from WhatsApp or email: the invoice page's look with a blue tick. */
export default async function ReceiptPage(props: PageProps<"/invoice/[token]/receipt">) {
  const missing = missingConfig();
  if (missing.length) return <SetupRequired missing={missing} />;
  const { token } = await props.params;
  const no = await receiptNo(props);
  if (!no || !allow(await clientKey("receipt-page"), 60, 60_000)) return <Unavailable />;
  const [invoice, receipt] = await Promise.all([loadPublicInvoice(token), anonDb().rpc("get_public_receipt", { p_token: token, p_receipt: no })]);
  const r = receipt.data as Receipt | null;
  if (!invoice || !r) return <Unavailable />;

  const doc = publicDoc(invoice, token);
  const card = invoice.card_color ?? doc.brand;
  const on = onColor(card);
  const reversed = r.status !== "confirmed";
  const amount = toPaise(String(r.amount));
  const tds = toPaise(String(r.tds_deducted ?? 0));
  const balance = toPaise(String(r.balance_after));
  const clientLogo = brandUrl(invoice.client.logo_path);
  const first = doc.client.name.trim().split(/\s+/)[0];
  const phone = whatsappNumber(doc.seller.phone);

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col gap-4 overflow-x-clip px-4 pb-12 pt-[max(1rem,env(safe-area-inset-top))]">
      {!reversed && <Confetti colors={[card, "#1d9bf0", "#eac119", "#1f6b5f", "#eaa7c7", "#ed773c"]} />}
      <header className="flex items-center justify-between gap-3">
        {doc.seller.logo ? (
          <img src={doc.seller.logo} alt={doc.seller.name} className="h-11 max-w-[160px] object-contain object-left sm:h-12" />
        ) : (
          <span className="min-w-0 truncate text-[15px] font-semibold">{doc.seller.name}</span>
        )}
        <span className="shrink-0 rounded-full bg-sunken px-3 py-1.5 text-[13px] font-medium">{reversed ? "Reversed" : "Paid"}</span>
      </header>

      <section className="rounded-[32px] p-6 sm:p-8" style={{ background: card, color: on }}>
        <div className="text-sm font-medium opacity-80">Payment receipt · {r.receipt_no}</div>
        <div className="mt-6 flex items-center gap-4">
          <span
            className="inline-flex size-16 shrink-0 items-center justify-center rounded-full text-white sm:size-20"
            style={{ background: reversed ? "#6f6a60" : "#1d9bf0", boxShadow: "0 0 0 5px #ffffff" }}
          >
            <Check className="size-9 sm:size-11" strokeWidth={3.2} />
          </span>
          <div className="min-w-0">
            <div className="display text-3xl font-extrabold leading-tight sm:text-4xl">{reversed ? "Payment reversed" : "Payment received"}</div>
            <div className="text-[15px] opacity-85">{reversed ? "This receipt is no longer valid." : `Thank you, ${first}!`}</div>
          </div>
        </div>
        <div className="num display mt-6 text-[3.2rem] font-extrabold leading-none sm:text-7xl">{formatINR(amount)}</div>
        <div className="mt-2 text-[14px] opacity-80">Received on {formatDate(r.paid_on)}</div>
        <dl className="mt-6 grid grid-cols-3 gap-3 border-t pt-4 text-[13px]" style={{ borderColor: `${on}33` }}>
          <div>
            <dt className="opacity-75">Invoice total</dt>
            <dd className="num font-semibold">{formatINR(doc.grand)}</dd>
          </div>
          <div>
            <dt className="opacity-75">Received to date</dt>
            <dd className="num font-semibold">{formatINR(toPaise(String(r.received_to_date)))}</dd>
          </div>
          <div>
            <dt className="opacity-75">Balance</dt>
            <dd className="num font-semibold">{balance > 0n ? formatINR(balance) : "Nil"}</dd>
          </div>
        </dl>
      </section>

      <div className="grid gap-2 sm:grid-cols-2">
        <DownloadButton href={`/api/invoice/${token}/receipt?no=${encodeURIComponent(r.receipt_no)}`} label="Download receipt" primary />
        <Link href={`/invoice/${token}`} className="inline-flex h-14 w-full items-center justify-center gap-2 rounded-full bg-surface px-5 text-[15px] font-semibold ring-1 ring-inset ring-line">
          <FileText className="size-4" /> View invoice {invoice.invoice_no}
        </Link>
      </div>

      <Section title="Received from">
        <div className="flex items-center gap-4">
          {clientLogo && <img src={clientLogo} alt="" className="size-20 shrink-0 rounded-2xl bg-white object-contain p-2 ring-1 ring-inset ring-line sm:size-24" />}
          <div className="min-w-0">
            <div className="text-xl font-semibold">{doc.client.name}</div>
            <div className="whitespace-pre-line text-[15px] text-ink-2">{[doc.client.business !== doc.client.name ? doc.client.business : null, doc.client.address].filter(Boolean).join("\n")}</div>
          </div>
        </div>
      </Section>

      <Section title="Payment details">
        <dl className="divide-y divide-line text-[15px]">
          {(
            [
              ["Receipt no.", r.receipt_no],
              ["Payment date", formatDate(r.paid_on)],
              r.mode ? ["Payment mode", paymentModeLabel(r.mode)] : null,
              r.reference ? ["Reference / UTR", r.reference] : null,
              tds > 0n ? ["TDS deducted", formatINR(tds)] : null,
              tds > 0n ? ["Total settled", formatINR(amount + tds)] : null,
              ["Against invoice", invoice.invoice_no ?? "—"],
              ["Balance due", balance > 0n ? formatINR(balance) : "Nil · paid in full"],
            ].filter(Boolean) as [string, string][]
          ).map(([label, value]) => (
            <div key={label} className="flex justify-between gap-3 py-2.5">
              <dt className="text-ink-2">{label}</dt>
              <dd className={label === "Balance due" && balance === 0n ? "font-semibold text-in" : "font-semibold"}>{value}</dd>
            </div>
          ))}
        </dl>
      </Section>

      {(doc.seller.phone || doc.seller.email) && (
        <Section title={`Contact ${doc.seller.name}`}>
          <div className="flex flex-wrap gap-2">
            {phone && (
              <a href={`https://wa.me/${phone}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-12 items-center gap-2 rounded-full bg-sunken px-5 font-medium">
                <MessageCircle className="size-4" /> WhatsApp
              </a>
            )}
            {doc.seller.phone && (
              <a href={`tel:${doc.seller.phone.replace(/\s/g, "")}`} className="inline-flex h-12 items-center gap-2 rounded-full bg-sunken px-5 font-medium">
                <Phone className="size-4" /> Call
              </a>
            )}
            {doc.seller.email && (
              <a href={`mailto:${doc.seller.email}`} className="inline-flex h-12 items-center gap-2 rounded-full bg-sunken px-5 font-medium">
                <Mail className="size-4" /> Email
              </a>
            )}
          </div>
        </Section>
      )}

      <footer className="mt-4 flex items-center justify-center gap-2 text-[13px] text-ink-3">
        Sent with <Logo compact />
      </footer>
    </div>
  );
}
