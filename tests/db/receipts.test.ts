import { beforeAll, describe, expect, it } from "vitest";
import { applyFrom, as, createDb, rpc, type Db } from "./harness";

const OWNER = "user_receipts";
const j = (v: unknown) => JSON.stringify(v);
const TOKEN = "r".repeat(43);
let db: Db;
let ws: string;
let inv: string;

const pay = (amount: string, paid_on: string, extra: Record<string, unknown> = {}) =>
  rpc<{ id: string }>(db, OWNER, "public.record_invoice_payment($1, $2::jsonb)", [inv, j({ amount, paid_on, mode: "upi", ...extra })]);
const receiptOf = async (id: string) => (await as(db, OWNER, (q) => q<{ receipt_no: string }>("select receipt_no from public.invoice_payments where id = $1", [id])))[0].receipt_no;

beforeAll(async () => {
  db = await createDb();
  ws = await rpc<string>(db, OWNER, "public.create_workspace($1, $2, $3)", ["VJAS", "Owner", null]);
  await rpc(db, OWNER, "public.save_invoice_settings($1, $2::jsonb)", [ws, j({ business_name: "VJAS", state_code: "27", number_prefix: "INV", number_padding: 3, number_start: 50 })]);
  inv = await rpc<string>(db, OWNER, "public.save_invoice($1::jsonb)", [j({ workspace_id: ws, invoice_type: "service", invoice_date: "2026-12-01", client_name: "Neha Shah", items: [{ name: "Maintenance", quantity: "1", rate: "1500" }] })]);
  await rpc(db, OWNER, "public.issue_invoice($1, $2, $3)", [inv, TOKEN, null]);
});

describe("payment receipts", () => {
  it("each payment gets the next receipt number, in its own series starting at 1", async () => {
    const a = await pay("500", "2026-12-02");
    const b = await pay("400", "2026-12-05", { tds_deducted: "100" });
    expect(await receiptOf(a.id)).toBe("RCPT/2026-27/001");
    expect(await receiptOf(b.id)).toBe("RCPT/2026-27/002");
  });

  it("the client's link shows each receipt and where the invoice stood after it", async () => {
    const r1 = await rpc<{ amount: number; received_to_date: number; balance_after: number }>(db, null, "public.get_public_receipt($1, $2)", [TOKEN, "RCPT/2026-27/001"]);
    expect(Number(r1.amount)).toBe(500);
    expect(Number(r1.balance_after)).toBe(1000);
    const r2 = await rpc<{ received_to_date: number; balance_after: number }>(db, null, "public.get_public_receipt($1, $2)", [TOKEN, "RCPT/2026-27/002"]);
    expect(Number(r2.received_to_date)).toBe(1000); // 500 + 400 + 100 TDS
    expect(Number(r2.balance_after)).toBe(500);
    const pub = await rpc<{ payments: { receipt_no: string }[] }>(db, null, "public.get_public_invoice($1)", [TOKEN]);
    expect(pub.payments.map((p) => p.receipt_no)).toEqual(["RCPT/2026-27/001", "RCPT/2026-27/002"]);
  });

  it("unknown receipts and other invoices' receipts are not found", async () => {
    expect(await rpc(db, null, "public.get_public_receipt($1, $2)", [TOKEN, "RCPT/2026-27/999"])).toBeNull();
    expect(await rpc(db, null, "public.get_public_receipt($1, $2)", ["x".repeat(43), "RCPT/2026-27/001"])).toBeNull();
  });

  it("payments recorded before this change get receipt numbers in the order they were made", async () => {
    const old = await createDb({ until: "20261201003400" });
    const w = await rpc<string>(old, OWNER, "public.create_workspace($1, $2, $3)", ["Old", "Owner", null]);
    await rpc(old, OWNER, "public.save_invoice_settings($1, $2::jsonb)", [w, j({ business_name: "Old", state_code: "27" })]);
    const i = await rpc<string>(old, OWNER, "public.save_invoice($1::jsonb)", [j({ workspace_id: w, invoice_type: "service", invoice_date: "2026-11-01", client_name: "C", items: [{ name: "X", quantity: "1", rate: "900" }] })]);
    await rpc(old, OWNER, "public.issue_invoice($1, $2, $3)", [i, "o".repeat(43), null]);
    await rpc(old, OWNER, "public.record_invoice_payment($1, $2::jsonb)", [i, j({ amount: "300", paid_on: "2026-11-20", mode: "cash" })]);
    await rpc(old, OWNER, "public.record_invoice_payment($1, $2::jsonb)", [i, j({ amount: "200", paid_on: "2026-11-10", mode: "cash" })]);
    await applyFrom(old, "20261201003400");
    const rows = await as(old, OWNER, (q) => q<{ paid_on: Date; receipt_no: string }>("select paid_on, receipt_no from public.invoice_payments where invoice_id = $1 order by paid_on", [i]));
    expect(rows.map((r) => r.receipt_no)).toEqual(["RCPT/2026-27/001", "RCPT/2026-27/002"]);
  });
});
