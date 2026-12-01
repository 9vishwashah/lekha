import { beforeAll, describe, expect, it } from "vitest";
import { as, createDb, rpc, type Db } from "./harness";

const OWNER = "user_logo_color";
const j = (v: unknown) => JSON.stringify(v);
let db: Db;
let ws: string;
let client: string;

const one = async <T>(sql: string, params: unknown[] = []) => (await as(db, OWNER, (q) => q<T>(sql, params)))[0];
const newInvoice = async () => {
  const id = await rpc<string>(db, OWNER, "public.save_invoice($1::jsonb)", [j({ workspace_id: ws, invoice_type: "service", invoice_date: "2026-12-01", contractor_id: client, client_name: "Neha Shah", items: [{ name: "Maintenance", quantity: "1", rate: "1500" }] })]);
  await rpc(db, OWNER, "public.set_invoice_look($1, $2::jsonb)", [id, j({ client_logo_path: `${ws}/sadattva.png` })]);
  return id;
};

beforeAll(async () => {
  db = await createDb();
  ws = await rpc<string>(db, OWNER, "public.create_workspace($1, $2, $3)", ["VJAS", "Owner", null]);
  await rpc(db, OWNER, "public.save_invoice_settings($1, $2::jsonb)", [ws, j({ business_name: "VJAS", state_code: "27" })]);
  await rpc(db, OWNER, "public.set_invoice_card_color($1, $2)", [ws, "#0b1594"]);
  client = (await one<{ id: string }>(`insert into public.contractors (workspace_id, name, kind, created_by) values ($1, 'Neha Shah', 'business', $2) returning id`, [ws, OWNER])).id;
});

describe("banner colour from the client's logo", () => {
  it("the logo's colour wins over the default card colour on the client's page and link preview", async () => {
    const id = await newInvoice();
    await rpc(db, OWNER, "public.set_invoice_logo_color($1, $2)", [id, "#5B3A8E"]);
    const token = "c".repeat(43);
    await rpc(db, OWNER, "public.issue_invoice($1, $2, $3)", [id, token, null]);
    expect((await rpc<{ card_color: string }>(db, null, "public.get_public_invoice($1)", [token])).card_color).toBe("#5b3a8e");
    expect((await rpc<{ card_color: string }>(db, null, "public.get_invoice_card($1)", [token])).card_color).toBe("#5b3a8e");
  });

  it("the next invoice for the same client and logo gets the colour straight away", async () => {
    const id = await newInvoice();
    expect((await one<{ client_logo_color: string }>("select client_logo_color from public.invoices where id = $1", [id])).client_logo_color).toBe("#5b3a8e");
  });

  it("a colour chosen for one invoice still wins; a changed logo drops the old colour", async () => {
    const id = await newInvoice();
    await rpc(db, OWNER, "public.set_invoice_look($1, $2::jsonb)", [id, j({ card_color: "#123456" })]);
    const token = "d".repeat(43);
    await rpc(db, OWNER, "public.issue_invoice($1, $2, $3)", [id, token, null]);
    expect((await rpc<{ card_color: string }>(db, null, "public.get_public_invoice($1)", [token])).card_color).toBe("#123456");
    await rpc(db, OWNER, "public.set_invoice_look($1, $2::jsonb)", [id, j({ client_logo_path: `${ws}/new-logo.png` })]);
    expect((await one<{ client_logo_color: string | null }>("select client_logo_color from public.invoices where id = $1", [id])).client_logo_color).toBeNull();
  });

  it("only real colours are accepted", async () => {
    const id = await newInvoice();
    await expect(rpc(db, OWNER, "public.set_invoice_logo_color($1, $2)", [id, "red"])).rejects.toThrow(/Not a colour/);
  });
});
