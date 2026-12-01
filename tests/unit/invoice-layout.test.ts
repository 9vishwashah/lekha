import { describe, expect, it } from "vitest";
import { docColumns, docFromDraft, docLayout, standardColumns, type DraftForm } from "@/lib/invoices/doc";

const draft = (layout: DraftForm["layout"]): DraftForm => ({
  invoice_type: "service", invoice_no: "", title: "Quarterly Invoice", invoice_date: "2026-12-01", due_date: "", payment_terms: "", template: "modern",
  client_name: "CRM Client", client_business: "", client_contact: "", client_address: "", client_gstin: "", client_state: "", client_country: "India",
  place_of_supply: "", gst_enabled: false, discount_kind: "amount", discount_value: "", charge_label: "", charge_amount: "", round_off: false,
  notes: "", terms: "", footer: "",
  items: [{ name: "CRM licence Q4", description: "", reference_url: "", sku: "", hsn: "", quantity: "1", unit: "", rate: "45000", discount_percent: "", tax_rate: "" }],
  layout,
});
const doc = (layout: DraftForm["layout"]) => docFromDraft(draft(layout), { business_name: "VJAS" }, {}, null);

describe("invoice columns", () => {
  it("default service invoice: Sr., Description, Qty, Rate, Amount", () => {
    expect(docColumns(doc({})).map((c) => c.key)).toEqual(["n", "item", "qty", "rate", "amount"]);
  });

  it("hides Qty and Rate for a description-and-amount invoice, and renames columns", () => {
    const cols = docColumns(doc({ columns: { qty: { hidden: true }, rate: { hidden: true }, item: { label: "Service" }, amount: { label: "Fee" } } }));
    expect(cols.map((c) => [c.key, c.label])).toEqual([["n", "Sr."], ["item", "Service"], ["amount", "Fee"]]);
  });

  it("the description and amount can never be hidden; the full list stays available to the editor", () => {
    const d = doc({ columns: { item: { hidden: true }, amount: { hidden: true } } });
    expect(docColumns(d).map((c) => c.key)).toEqual(["n", "item", "qty", "rate", "amount"]);
    expect(standardColumns(d).length).toBe(5);
  });

  it("amounts are unaffected by hidden columns", () => {
    expect(doc({ columns: { qty: { hidden: true }, rate: { hidden: true } } }).grand).toBe(4500000n);
  });
});

describe("letterhead layout", () => {
  it("no letterhead means no reserved space", () => {
    expect(docLayout({})).toMatchObject({ letterhead: null, top: 0, bottom: 0 });
  });
});
