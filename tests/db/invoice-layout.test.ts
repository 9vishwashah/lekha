import { beforeAll, describe, expect, it } from "vitest";
import { as, createDb, rpc, type Db } from "./harness";

const OWNER = "user_layout_owner";
const j = (v: unknown) => JSON.stringify(v);
let db: Db;
let ws: string;
let id: string;

const layoutOf = async (invoice: string) => (await as(db, OWNER, (q) => q<{ layout: Record<string, unknown> }>("select layout from public.invoices where id = $1", [invoice])))[0].layout;
const set = (invoice: string, p: unknown) => rpc(db, OWNER, "public.set_invoice_layout($1, $2::jsonb)", [invoice, j(p)]);

beforeAll(async () => {
  db = await createDb();
  ws = await rpc<string>(db, OWNER, "public.create_workspace($1, $2, $3)", ["Layout", "Owner", null]);
  await rpc(db, OWNER, "public.save_invoice_settings($1, $2::jsonb)", [ws, j({ business_name: "Layout Co", state_code: "27" })]);
  id = await rpc<string>(db, OWNER, "public.save_invoice($1::jsonb)", [j({ workspace_id: ws, invoice_type: "service", invoice_date: "2026-12-01", client_name: "CRM Client", items: [{ name: "Quarterly CRM licence", quantity: "1", rate: "45000" }] })]);
});

describe("invoice layout", () => {
  it("stores a letterhead with its header and footer space, and renamed or hidden columns", async () => {
    await set(id, { letterhead: `${ws}/head.jpg`, top: 22, bottom: 12, columns: { qty: { hidden: true }, rate: { hidden: true }, item: { label: "Service" }, amount: { label: "Fee", hidden: true } } });
    expect(await layoutOf(id)).toEqual({
      letterhead: `${ws}/head.jpg`,
      top: 22,
      bottom: 12,
      columns: { qty: { hidden: true }, rate: { hidden: true }, item: { label: "Service" }, amount: { label: "Fee" } }, // amount can't be hidden
    });
    const settings = (await as(db, OWNER, (q) => q<{ letterhead_path: string }>("select letterhead_path from public.invoice_settings where workspace_id = $1", [ws])))[0];
    expect(settings.letterhead_path).toBe(`${ws}/head.jpg`);
  });

  it("refuses a letterhead from another workspace and silly spacing", async () => {
    await expect(set(id, { letterhead: "someone-else/head.jpg" })).rejects.toThrow(/Upload the letterhead again/);
    await expect(set(id, { letterhead: `${ws}/head.jpg`, top: 80 })).rejects.toThrow(/header space/);
  });

  it("removing the letterhead drops its spacing too; unknown columns are ignored", async () => {
    await set(id, { columns: { qty: { hidden: true }, bogus: { hidden: true } } });
    expect(await layoutOf(id)).toEqual({ columns: { qty: { hidden: true } } });
  });

  it("a duplicate keeps the layout, and the client's page receives it", async () => {
    await set(id, { letterhead: `${ws}/head.jpg`, columns: { rate: { hidden: true } } });
    const copy = await rpc<string>(db, OWNER, "public.duplicate_invoice($1, $2)", [id, null]);
    expect(await layoutOf(copy)).toMatchObject({ letterhead: `${ws}/head.jpg`, columns: { rate: { hidden: true } } });
    const token = "L".repeat(43);
    await rpc(db, OWNER, "public.issue_invoice($1, $2, $3)", [id, token, null]);
    const pub = await rpc<{ layout: { letterhead: string } }>(db, null, "public.get_public_invoice($1)", [token]);
    expect(pub.layout.letterhead).toBe(`${ws}/head.jpg`);
  });
});

describe("hiding the total", () => {
  it("is kept by set_invoice_layout, and only when turned on", async () => {
    const { createDb, rpc, as } = await import("./harness");
    const db = await createDb();
    const ws = await rpc<string>(db, "user_hide", "public.create_workspace($1, $2, $3)", ["H", "Owner", null]);
    const id = await rpc<string>(db, "user_hide", "public.save_invoice($1::jsonb)", [JSON.stringify({ workspace_id: ws, invoice_type: "service", invoice_date: "2026-12-16", client_name: "C", items: [{ name: "X", quantity: "1", rate: "10" }] })]);
    const layout = async () => (await as(db, "user_hide", (q) => q<{ layout: Record<string, unknown> }>("select layout from public.invoices where id = $1", [id])))[0].layout;
    await rpc(db, "user_hide", "public.set_invoice_layout($1, $2::jsonb)", [id, JSON.stringify({ hide_total: true })]);
    expect(await layout()).toEqual({ hide_total: true });
    await rpc(db, "user_hide", "public.set_invoice_layout($1, $2::jsonb)", [id, JSON.stringify({ hide_total: false })]);
    expect(await layout()).toEqual({});
  });
});
