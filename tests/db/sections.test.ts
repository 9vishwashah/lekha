import { describe, expect, it } from "vitest";
import { as, createDb, rpc } from "./harness";

const OWNER = "user_sections";
const j = (v: unknown) => JSON.stringify(v);

describe("sections and a hidden total", () => {
  it("keep each line's section, copy it to the invoice, and keep the total off the link preview", async () => {
    const db = await createDb();
    const ws = await rpc<string>(db, OWNER, "public.create_workspace($1, $2, $3)", ["S", "Owner", null]);
    await rpc(db, OWNER, "public.save_invoice_settings($1, $2::jsonb)", [ws, j({ business_name: "S", state_code: "27" })]);
    const id = await rpc<string>(db, OWNER, "public.save_invoice($1::jsonb)", [j({
      workspace_id: ws, invoice_type: "quotation", invoice_date: "2026-12-16", due_date: "2099-12-31", client_name: "C",
      items: [{ name: "Build", quantity: "1", rate: "1000", section: " One time " }, { name: "Hosting", quantity: "1", rate: "300", section: "Quarterly" }, { name: "Extra", quantity: "1", rate: "5", section: "" }],
    })]);
    await rpc(db, OWNER, "public.set_invoice_layout($1, $2::jsonb)", [id, j({ hide_total: true, section_totals: true })]);
    const token = "s".repeat(43);
    await rpc(db, OWNER, "public.issue_invoice($1, $2, $3)", [id, token, null]);

    const pub = await rpc<{ items: { section: string | null }[]; layout: Record<string, boolean> }>(db, null, "public.get_public_invoice($1)", [token]);
    expect(pub.items.map((i) => i.section)).toEqual(["One time", "Quarterly", null]);
    expect(pub.layout).toEqual({ hide_total: true, section_totals: true });
    const card = await rpc<{ amount: number | null }>(db, null, "public.get_invoice_card($1)", [token]);
    expect(card.amount).toBeNull();

    const inv = await rpc<string>(db, OWNER, "public.convert_quotation($1)", [id]);
    const rows = await as(db, OWNER, (q) => q<{ section: string | null }>("select section from public.invoice_items where invoice_id = $1 order by position", [inv]));
    expect(rows.map((r) => r.section)).toEqual(["One time", "Quarterly", null]);
    // The quotation still has its total; only what is shown changes.
    const [q] = await as(db, OWNER, (x) => x<{ grand_total: string }>("select grand_total from public.invoices where id = $1", [id]));
    expect(q.grand_total).toBe("1305.00");
  });
});
