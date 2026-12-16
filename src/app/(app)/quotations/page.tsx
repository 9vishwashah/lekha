import Link from "next/link";
import { Plus, Settings2 } from "lucide-react";
import { getWorkspace } from "@/lib/server/context";
import { listQuotations } from "@/lib/server/invoices";
import { STATUS_LABEL, STATUS_TONE, type InvoiceStatus, invoiceStatus } from "@/lib/domain/invoice";
import { sum, toPaise } from "@/lib/domain/money";
import { formatDateShort, relativeTime, todayISO } from "@/lib/domain/dates";
import { FilterChips } from "@/components/app/pending-nav";
import { IntentLink } from "@/components/app/intent-link";
import { Amount, Money } from "@/components/ui/amount";
import { Badge, EmptyState, PageHeader } from "@/components/ui/bits";
import { LinkButton } from "@/components/ui/button";
import { InvoiceRowMenu } from "../invoices/row-menu";

export const metadata = { title: "Quotations" };

/** Finished, not yet accepted and still valid. */
const WAITING: InvoiceStatus[] = ["issued", "sent", "viewed"];
const FILTERS = [
  { key: "all", label: "All" },
  { key: "waiting", label: "Waiting for reply" },
  { key: "accepted", label: "Accepted" },
  { key: "expired", label: "Expired" },
  { key: "draft", label: "Draft" },
  { key: "cancelled", label: "Cancelled" },
];

export default async function QuotationsPage(props: PageProps<"/quotations">) {
  const ctx = await getWorkspace();
  const params = (await props.searchParams) as Record<string, string>;
  const today = todayISO();
  const rows = (await listQuotations(ctx.db, ctx.workspace.id)).map((r) => ({ ...r, state: invoiceStatus(r, today) }));
  const show = FILTERS.some((f) => f.key === params.show) ? params.show : "all";
  const q = (params.q ?? "").trim().toLowerCase();
  const inGroup = (key: string) => rows.filter((r) => key === "all" || (key === "waiting" ? WAITING.includes(r.state) : r.state === key));
  const visible = inGroup(show).filter((r) => !q || [r.invoice_no, r.title, r.client_name, r.client_business].some((v) => v?.toLowerCase().includes(q)));
  const href = (key: string) => {
    const qs = new URLSearchParams({ ...(params.q && { q: params.q }), ...(key !== "all" && { show: key }) }).toString();
    return qs ? `/quotations?${qs}` : "/quotations";
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Quotations"
        actions={
          <>
            <Link href="/invoices/settings?tab=numbers" className="inline-flex h-12 items-center gap-2 rounded-full px-4 font-medium hover:bg-sunken">
              <Settings2 className="size-4" /> Settings
            </Link>
            {ctx.canWrite && (
              <LinkButton href="/quotations/new">
                <Plus className="size-5" /> Create quotation
              </LinkButton>
            )}
          </>
        }
      >
        <p className="mt-2 text-ink-2">Send a price. When they say yes, turn it into an invoice, then a receipt.</p>
      </PageHeader>

      {rows.length > 0 && (
        <>
          <section aria-label="Totals" className="grid grid-cols-2 gap-3">
            {[
              { key: "waiting", label: "Waiting for reply", cls: "bg-lavender text-ink" },
              { key: "accepted", label: "Accepted", cls: "bg-green text-white" },
            ].map((t) => {
              const group = inGroup(t.key);
              return (
                <Link key={t.key} href={href(t.key)} className={`flex min-h-32 min-w-0 flex-col justify-between rounded-[var(--radius-card)] p-5 ${t.cls}`}>
                  <span className="text-sm font-semibold">{t.label}</span>
                  <span className="min-w-0">
                    <Amount value={sum(group.map((r) => toPaise(r.grand_total)))} size="lg" className="block truncate text-[1.5rem] sm:text-[1.9rem]" />
                    <span className="block truncate text-[13px] opacity-80">
                      {group.length} {group.length === 1 ? "quotation" : "quotations"}
                    </span>
                  </span>
                </Link>
              );
            })}
          </section>
          <div className="flex flex-col gap-3">
            <form action="/quotations" className="flex gap-2">
              {show !== "all" && <input type="hidden" name="show" value={show} />}
              <label htmlFor="qq" className="sr-only">
                Search quotations
              </label>
              <input
                id="qq"
                name="q"
                defaultValue={params.q}
                placeholder="Search number, client or title"
                className="h-12 min-w-0 flex-1 rounded-full bg-surface px-5 text-[16px] ring-1 ring-inset ring-line focus:outline-none focus:ring-2 focus:ring-ink"
              />
              <button type="submit" className="h-12 rounded-full bg-ink px-5 font-medium text-surface">
                Search
              </button>
            </form>
            <FilterChips label="Filter quotations" active={show} items={FILTERS.map((f) => ({ key: f.key, href: href(f.key), label: f.label }))} />
          </div>
        </>
      )}

      {visible.length === 0 ? (
        <EmptyState
          title={rows.length === 0 ? "Create your first quotation" : "Nothing matches"}
          body={rows.length === 0 ? "Share it on WhatsApp like an invoice. It adds nothing to your books until you turn it into one." : "Try another filter or search."}
          action={rows.length === 0 && ctx.canWrite ? <LinkButton href="/quotations/new">Create quotation</LinkButton> : undefined}
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {visible.map((r) => (
            <li key={r.id} className="flex items-stretch gap-1 rounded-[24px] bg-surface ring-1 ring-inset ring-line/70">
              <IntentLink href={r.status === "draft" && ctx.canWrite ? `/invoices/${r.id}/edit` : `/invoices/${r.id}`} className="flex min-w-0 flex-1 flex-col gap-2 rounded-l-[24px] p-4 hover:bg-white sm:flex-row sm:items-center sm:gap-4 sm:p-5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-semibold">{r.client_business || r.client_name || "No client yet"}</span>
                    <Badge tone={STATUS_TONE[r.state]}>{STATUS_LABEL[r.state]}</Badge>
                  </div>
                  <div className="truncate text-[13px] text-ink-3">{[r.invoice_no ?? "No number yet", r.title].filter(Boolean).join(" · ")}</div>
                  <div className="truncate text-[13px] text-ink-3">
                    {formatDateShort(r.invoice_date, today)}
                    {r.due_date ? ` · valid until ${formatDateShort(r.due_date, today)}` : ""} · updated {relativeTime(r.updated_at)}
                  </div>
                </div>
                <Money value={toPaise(r.grand_total)} className="text-[17px] font-bold" />
              </IntentLink>
              <InvoiceRowMenu
                id={r.id}
                status={r.status}
                canWrite={ctx.canWrite}
                canPay={false}
                canConvert={r.status === "issued" && !r.accepted}
                message={{ clientName: r.client_name ?? "there", invoiceNo: r.invoice_no ?? "", total: r.grand_total, dueDate: r.due_date, phone: r.client_phone, type: r.invoice_type, hideTotal: Boolean(r.layout?.hide_total), business: ctx.workspace.name }}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
