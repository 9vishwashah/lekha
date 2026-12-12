import { NewDocument } from "./new-document";

export const metadata = { title: "New invoice" };

export default async function CreateInvoice(props: PageProps<"/invoices/new/create">) {
  const params = (await props.searchParams) as Record<string, string>;
  return <NewDocument type={params.type ?? "service"} back="/invoices/new" />;
}
