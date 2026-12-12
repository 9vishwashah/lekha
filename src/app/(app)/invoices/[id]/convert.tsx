"use client";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { convertQuotation, issueInvoice } from "@/app/(app)/actions/invoices";
import { formatINR, toPaise } from "@/lib/domain/money";

/** The client said yes: makes the invoice from the quotation, to check first or to issue straight away. */
export function ConvertSheet({ id, no, clientName, total, onClose }: { id: string; no: string; clientName: string; total: string; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();

  const create = (issueNow: boolean) =>
    start(async () => {
      const made = await convertQuotation(id);
      if (!made.ok) return void toast.error(made.error);
      const invoice = made.data!.id;
      if (!issueNow) {
        toast.success("Draft invoice ready. Check it, then issue.");
        return router.push(`/invoices/${invoice}/edit`);
      }
      const issued = await issueInvoice(invoice);
      if (!issued.ok) {
        // For example a GST line without its HSN code: the draft is safe, so finish it there.
        toast.error(issued.error);
        return router.push(`/invoices/${invoice}/edit`);
      }
      toast.success(`Invoice ${issued.data!.invoiceNo} issued`);
      router.push(`/invoices/${invoice}`);
      router.refresh();
    });

  return (
    <Sheet open onClose={onClose} title="Create the invoice" description={`From quotation ${no}. The client, lines, GST and terms come with it.`}>
      <div className="flex flex-col gap-3 pb-2">
        <dl className="divide-y divide-line rounded-2xl bg-white px-4 text-[15px] ring-1 ring-inset ring-line">
          <div className="flex justify-between gap-4 py-3">
            <dt className="text-ink-2">Client</dt>
            <dd className="text-right font-semibold">{clientName}</dd>
          </div>
          <div className="flex justify-between gap-4 py-3">
            <dt className="text-ink-2">Total</dt>
            <dd className="num font-semibold">{formatINR(toPaise(total))}</dd>
          </div>
        </dl>
        <p className="text-[14px] text-ink-2">Dated today, with your usual time to pay. The quotation is marked accepted. When the client pays, record it on the invoice and the receipt is made for you.</p>
        <Button size="lg" disabled={pending} onClick={() => create(false)}>
          {pending ? "Creating…" : "Create and check first"} <ArrowRight className="size-4" />
        </Button>
        <Button size="lg" variant="secondary" disabled={pending} onClick={() => create(true)}>
          Create and issue now
        </Button>
      </div>
    </Sheet>
  );
}
