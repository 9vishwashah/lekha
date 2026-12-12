import Link from "next/link";
import { Check, ChevronRight } from "lucide-react";
import { cn } from "@/lib/cn";
import type { TrailInvoice } from "@/lib/server/invoices";

interface Step {
  label: string;
  detail: string;
  href?: string;
  done: boolean;
  current: boolean;
}

/** Quotation → Invoice → Receipt, with a link to each document that exists. */
export function DocumentTrail({ current, quotation, invoice, receipts }: { current: "quotation" | "invoice"; quotation: TrailInvoice; invoice: TrailInvoice | null; receipts: string[] }) {
  const steps: Step[] = [
    { label: "Quotation", detail: quotation.invoice_no ?? "Draft", href: `/invoices/${quotation.id}`, done: quotation.status !== "draft", current: current === "quotation" },
    { label: "Invoice", detail: invoice ? (invoice.invoice_no ?? "Draft") : "Not made yet", href: invoice ? `/invoices/${invoice.id}` : undefined, done: invoice?.status === "issued", current: current === "invoice" },
    {
      label: receipts.length > 1 ? "Receipts" : "Receipt",
      detail: receipts.length > 1 ? `${receipts.length} receipts` : (receipts[0] ?? "When they pay"),
      href: invoice && receipts.length ? `/invoices/${invoice.id}#payments` : undefined,
      done: receipts.length > 0,
      current: false,
    },
  ];
  return (
    <nav aria-label="Quotation to receipt">
      <ol className="flex items-stretch gap-1 rounded-[24px] bg-surface p-2 ring-1 ring-inset ring-line/70">
        {steps.map((s, i) => {
          const body = (
            <>
              <span className="flex items-center gap-1.5 text-[13px] font-semibold">
                {s.done && <Check className="size-3.5 shrink-0 text-in" strokeWidth={3} aria-label="Done" />}
                {s.label}
              </span>
              <span className={cn("block text-[13px] leading-snug [overflow-wrap:anywhere]", s.href ? "text-ink-2" : "text-ink-3")}>{s.detail}</span>
            </>
          );
          const cls = cn("block min-w-0 flex-1 rounded-2xl px-2.5 py-2.5 sm:px-3", s.current && "bg-sunken");
          return (
            <li key={s.label} className="flex min-w-0 flex-1 items-center gap-1">
              {i > 0 && <ChevronRight className="hidden size-4 shrink-0 text-ink-3 sm:block" aria-hidden />}
              {s.href && !s.current ? (
                <Link href={s.href} className={cn(cls, "hover:bg-white")}>
                  {body}
                </Link>
              ) : (
                <div aria-current={s.current ? "step" : undefined} className={cls}>
                  {body}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
