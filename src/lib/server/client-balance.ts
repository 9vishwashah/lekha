import "server-only";
import type { Db } from "@/lib/supabase/server";
import type { Paise } from "@/lib/domain/money";
import { listContractors } from "./queries";
import { listInvoices } from "./invoices";
import { ledgerBalances } from "./workspace-data";
import { externalNet, loadSharedAccountRows, peoplePositions } from "./people";
import { loadBooks } from "./books";

/**
 * The one figure a client's page shows at the top: your books with them (ledgers, invoices,
 * advances, expenses) plus what they recorded with you in their own Lekha. Positive: they owe you.
 * The reminder email uses this too, so the amount emailed always matches the page.
 */
export async function clientNetBalance(db: Db, workspaceId: string, userId: string, contractorId: string): Promise<Paise> {
  const [balances, clients, shared, invoices] = await Promise.all([
    ledgerBalances(db, workspaceId),
    listContractors(db, workspaceId),
    loadSharedAccountRows(db),
    listInvoices(db, workspaceId),
  ]);
  const position = peoplePositions(workspaceId, userId, balances, shared, invoices, clients).byClient.get(contractorId);
  const books = await loadBooks(db, workspaceId, shared);
  return (books.positions.get(contractorId) ?? 0n) + externalNet(position);
}
