import { beforeAll, describe, expect, it } from "vitest";
import { as, createDb, rpc, type Db } from "./harness";

const OWNER = "user_quote";
const OUTSIDER = "user_other";
const j = (v: unknown) => JSON.stringify(v);
let db: Db;
let ws: string;
let client: string;
let ledger: string;
let n = 0;
const token = () => String(++n).padStart(4, "0").repeat(11).slice(0, 43);

let profile: string;
const save = (extra: Record<string, unknown> = {}) =>
  rpc<string>(db, OWNER, "public.save_invoice($1::jsonb)", [
    j({ workspace_id: ws, invoice_type: "quotation", invoice_date: "2026-12-01", due_date: "2099-12-31", client_name: "Regal Impex", contractor_id: client, ledger_id: ledger, title: "Website", items: [{ name: "Website", quantity: "1", rate: "25000" }], ...extra }),
  ]);
const issue = async (id: string, t = token()) => ({ ...(await rpc<{ invoice_no: string }>(db, OWNER, "public.issue_invoice($1, $2, $3)", [id, t, null])), token: t });
const convert = (id: string, who = OWNER) => rpc<string>(db, who, "public.convert_quotation($1)", [id]);
const pay = (id: string, amount: string) => rpc<{ id: string }>(db, OWNER, "public.record_invoice_payment($1, $2::jsonb)", [id, j({ amount, paid_on: "2026-12-05", mode: "upi" })]);
const row = async (id: string) =>
  (await as(db, OWNER, (q) => q<Record<string, string | null>>("select invoice_type, status, invoice_no, quotation_id, ledger_id, title, grand_total, transaction_id from public.invoices where id = $1", [id])))[0];
const entries = () => as(db, OWNER, (q) => q("select id from public.transactions where ledger_id = $1", [ledger]));
const publicStatus = async (t: string) => (await rpc<{ status: string }>(db, null, "public.get_public_invoice($1)", [t])).status;

beforeAll(async () => {
  db = await createDb();
  ws = await rpc<string>(db, OWNER, "public.create_workspace($1, $2, $3)", ["VJAS", "Owner", null]);
  await rpc(db, OWNER, "public.save_invoice_settings($1, $2::jsonb)", [ws, j({ business_name: "VJAS", state_code: "27", number_prefix: "INV", number_padding: 3, number_start: 50 })]);
  profile = await rpc<string>(db, OWNER, "public.save_payment_profile($1, $2::jsonb)", [ws, j({ label: "HDFC", upi_id: "vjas@ybl", bank_account: "50200101095482", bank_ifsc: "HDFC0000423" })]);
  client = (await as(db, OWNER, (q) => q<{ id: string }>("insert into public.contractors (workspace_id, name, created_by) values ($1, 'Regal Impex', $2) returning id", [ws, OWNER])))[0].id;
  ledger = await rpc<string>(db, OWNER, "public.create_ledger($1::jsonb)", [j({ workspace_id: ws, name: "Regal", ledger_type: "basic", perspective: "party", contractor_id: client })]);
});

describe("quotation to invoice to receipt", () => {
  it("has its own numbers, posts nothing, owes nothing and takes no payments", async () => {
    const id = await save({ payment_config: { profile_id: profile, upi: true, bank: true, qr_mode: "dynamic" } });
    const { invoice_no, token: t } = await issue(id);
    expect(invoice_no).toBe("QT/2026-27/001");
    expect(await entries()).toHaveLength(0);
    expect(Number(await rpc(db, OWNER, "public.client_balance($1)", [client]))).toBe(0);
    await expect(pay(id, "100")).rejects.toThrow(/quotation takes no payments/);
    await expect(rpc(db, OWNER, "public.record_invoice_reminder($1, $2)", [id, "custom"])).rejects.toThrow(/nothing to remind/);
    await expect(rpc(db, null, "public.submit_payment_claim($1, $2::jsonb)", [t, j({ amount: "1", paid_on: "2026-12-05" })])).rejects.toThrow(/not accepting/);
    // The payment details chosen on it reach the link, for the advance.
    expect((await rpc<{ payment: { bank?: { account: string } } }>(db, null, "public.get_public_invoice($1)", [t])).payment.bank?.account).toBe("50200101095482");
    // One that chose none shows none.
    const none = await issue(await save({ payment_config: { none: true } }));
    expect((await rpc<{ payment: object }>(db, null, "public.get_public_invoice($1)", [none.token])).payment).toEqual({});
  });

  it("becomes one invoice, which posts to the ledger and gives a receipt", async () => {
    const id = await save();
    const { token: t } = await issue(id);
    expect(await publicStatus(t)).toBe("issued");
    const inv = await convert(id);
    expect(await convert(id)).toBe(inv);
    expect(await row(inv)).toMatchObject({ invoice_type: "service", status: "draft", invoice_no: null, quotation_id: id, ledger_id: ledger, title: "Website", grand_total: "25000.00" });
    expect(await publicStatus(t)).toBe("accepted");

    expect((await issue(inv)).invoice_no).toBe("INV/2026-27/050");
    expect(await entries()).toHaveLength(1);
    expect(Number(await rpc(db, OWNER, "public.client_balance($1)", [client]))).toBe(25000);
    const p = await pay(inv, "25000");
    const [receipt] = await as(db, OWNER, (q) => q<{ receipt_no: string }>("select receipt_no from public.invoice_payments where id = $1", [p.id]));
    expect(receipt.receipt_no).toBe("RCPT/2026-27/001");
  });

  it("can be invoiced again only after its invoice is cancelled or its draft deleted", async () => {
    const id = await save({ ledger_id: "" });
    await issue(id);
    const first = await convert(id);
    await issue(first);
    await rpc(db, OWNER, "public.cancel_invoice($1, $2)", [first, "Wrong price"]);
    const second = await convert(id);
    expect(second).not.toBe(first);
    await rpc(db, OWNER, "public.delete_draft_invoice($1)", [second]);
    expect(await convert(id)).not.toBe(second);
  });

  it("refuses drafts, invoices, other workspaces and switching type by editing", async () => {
    const id = await save();
    await expect(convert(id)).rejects.toThrow(/Finish the quotation/);
    await issue(id);
    await expect(convert(id, OUTSIDER)).rejects.toThrow();
    const inv = await convert(id);
    await expect(convert(inv)).rejects.toThrow(/Only a quotation/);
    const body = { id, invoice_date: "2026-12-01", client_name: "Regal Impex", contractor_id: client, ledger_id: ledger, items: [{ name: "Website", quantity: "1", rate: "30000" }] };
    const edit = (type: string) => rpc(db, OWNER, "public.edit_issued_invoice($1::jsonb)", [j({ ...body, invoice_type: type })]);
    await expect(edit("service")).rejects.toThrow(/cannot become an invoice/);
    await edit("quotation");
    expect((await row(id)).grand_total).toBe("30000.00");
  });

  it("expires instead of going overdue, and a GST quotation becomes a tax invoice", async () => {
    const old = await save({ invoice_date: "2020-01-01", due_date: "2020-01-15" });
    expect(await publicStatus((await issue(old)).token)).toBe("expired");
    await rpc(db, OWNER, "public.save_invoice_settings($1, $2::jsonb)", [ws, j({ business_name: "VJAS", gst_registered: true, gstin: "27ABCDE1234F1Z5" })]);
    const gst = await save({ gst_enabled: true, place_of_supply: "27", items: [{ name: "Work", quantity: "1", rate: "1000", tax_rate: "18" }] });
    await issue(gst); // no HSN needed to quote
    expect(await row(await convert(gst))).toMatchObject({ invoice_type: "gst", grand_total: "1180.00" });
  });

  it("uses the quotation prefix and validity from settings", async () => {
    await rpc(db, OWNER, "public.set_quotation_settings($1, $2, $3)", [ws, "EST", 30]);
    const id = await save();
    expect((await issue(id)).invoice_no).toMatch(/^EST\/2026-27\//);
    const copy = await rpc<string>(db, OWNER, "public.duplicate_invoice($1)", [id]);
    const [d] = await as(db, OWNER, (q) => q<{ days: number; invoice_type: string }>("select due_date - invoice_date as days, invoice_type from public.invoices where id = $1", [copy]));
    expect(d).toEqual({ days: 30, invoice_type: "quotation" });
    await expect(rpc(db, OUTSIDER, "public.set_quotation_settings($1, $2, $3)", [ws, "X", 1])).rejects.toThrow();
  });
});
