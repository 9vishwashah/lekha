import { NewDocument } from "@/app/(app)/invoices/new/create/new-document";

export const metadata = { title: "New quotation" };

export default function NewQuotation() {
  return <NewDocument type="quotation" back="/quotations" />;
}
