"use client";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowDownLeft, ArrowUpRight, Plus } from "lucide-react";
import { toast } from "sonner";
import { adoptDirectLedger } from "@/app/(app)/actions/records";
import { LinkButton } from "@/components/ui/button";

/**
 * The three things you do on someone's page: money you paid (an expense with them, or money to
 * them), money you received from them, or a separate ledger with them. Each opens with them chosen.
 */
export function ClientMoneyButtons({ client }: { client: { id: string; name: string } }) {
  return (
    <>
      <LinkButton href={`/entries/new?tab=paid&with=${client.id}`}>
        <ArrowUpRight className="size-4" /> Paid
      </LinkButton>
      <LinkButton href={`/entries/new?tab=received&with=${client.id}`}>
        <ArrowDownLeft className="size-4" /> Received
      </LinkButton>
      <LinkButton href={`/ledgers/new?contractor=${client.id}&people=${client.id}`} variant="secondary">
        <Plus className="size-4" /> Create ledger
      </LinkButton>
    </>
  );
}

/** Asked for, never automatic: a two-person account may have a name and purpose of its own. */
export function AdoptAccount({ ledgerId, ledgerName, clientName }: { ledgerId: string; ledgerName: string; clientName: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      className="mt-2 min-h-11 text-sm font-medium text-ink-2 underline underline-offset-4 hover:text-ink disabled:opacity-50"
      onClick={() =>
        start(async () => {
          if (!confirm(`Make “${ledgerName}” the main account with ${clientName}? New expenses and payments on this page will go here. Nothing already in it changes.`)) return;
          const res = await adoptDirectLedger(ledgerId);
          if (!res.ok) return void toast.error(res.error);
          toast.success(res.message ?? "Done");
          router.refresh();
        })
      }
    >
      Use as main account
    </button>
  );
}
