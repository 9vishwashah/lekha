import { renderCard } from "@/lib/og";
import { anonDb } from "@/lib/supabase/server";
import { allow, clientKey } from "@/lib/server/rate-limit";
import { loadInvoiceCard } from "@/lib/server/invoices";
import { brandUrl } from "@/lib/invoices/doc";
import { formatINR, toPaise } from "@/lib/domain/money";

export const runtime = "nodejs";

async function logoData(path: string | null) {
  const url = brandUrl(path);
  if (!url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    return `data:${res.headers.get("content-type") ?? "image/png"};base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`;
  } catch {
    return null;
  }
}

/** The WhatsApp preview of a receipt link: a blue tick, "Payment received", the amount. */
export async function GET(request: Request, ctx: RouteContext<"/invoice/[token]/receipt/card">) {
  const { token } = await ctx.params;
  const no = (new URL(request.url).searchParams.get("no") ?? "").slice(0, 80);
  const ok = allow(await clientKey("receipt-card"), 30, 60_000);
  const [card, receipt] = ok && no ? await Promise.all([loadInvoiceCard(token), anonDb().rpc("get_public_receipt", { p_token: token, p_receipt: no })]) : [null, null];
  const r = receipt?.data as { amount: number | string; status: string } | null | undefined;
  if (!card || !r) {
    return renderCard({ kicker: "Lekha", title: "Link not active", headline: "Ask the sender for a new link", badge: "Receipt", color: "ink" });
  }
  const business = card.business ?? "Receipt";
  const reversed = r.status !== "confirmed";
  return renderCard({
    kicker: `${business} · Payment receipt`,
    title: reversed ? "Payment reversed" : "Payment received",
    headline: `Receipt No. ${no}`,
    amount: formatINR(toPaise(String(r.amount))),
    badge: reversed ? "Receipt" : "Paid · Thank you",
    color: "ink",
    hex: card.card_color,
    brandLogo: await logoData(card.logo_path),
    tick: !reversed,
  });
}
